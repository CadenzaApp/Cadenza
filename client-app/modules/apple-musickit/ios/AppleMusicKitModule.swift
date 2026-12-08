import ExpoModulesCore
import Foundation
@preconcurrency import MusicKit

/// An error this module throws across the bridge.
///
/// ExpoModulesCore renders a thrown `Exception` to JavaScript as
/// `"<name>: <reason>"`, but the base `Exception(name:description:)`
/// initializer only sets `description` and leaves `reason` at its
/// `"undefined reason"` default. That turned every error here into
/// `"ERR_APPLE_MUSIC_API: undefined reason"` and threw away the status code and
/// body Apple sent back. Overriding `reason` is what actually reaches JS.
internal final class MusicKitException: Exception, @unchecked Sendable {
    private let bridgeReason: String

    override var reason: String { bridgeReason }
    // The name is already an ERR_* code. Expo's default conversion expects a
    // class name and would turn it into an unrecognizable ERR_E_RR_* value.
    override var code: String { name }

    init(
        name: String,
        reason: String,
        file: String = #fileID,
        line: UInt = #line,
        function: String = #function
    ) {
        self.bridgeReason = reason
        super.init(file: file, line: line, function: function)
        self.name = name
    }
}

private final class StaticDeveloperTokenProvider: MusicUserTokenProvider,
    MusicDeveloperTokenProvider, @unchecked Sendable
{
    private let token: String

    init(token: String) {
        self.token = token
        super.init()
    }

    func developerToken(options: MusicTokenRequestOptions) async throws -> String {
        token
    }
}

public class AppleMusicKitModule: Module {
    private var developerToken: String?
    private var userToken: String?
    private var storefrontID: String?

    private func makeAPIRequest(
        path: String,
        method: String = "GET",
        body: Data? = nil,
        allowNotFound: Bool = false
    ) async throws -> [String: Any] {
        guard let developerToken, !developerToken.isEmpty else {
            throw MusicKitException(name: "ERR_MISSING_TOKEN", reason: "Missing Apple Music developer token.")
        }
        // the catalog answers to the developer token alone, which is what lets
        // someone without Apple Music search and hear previews. everything
        // under /v1/me is theirs and needs the user token
        let userToken = self.userToken.flatMap { $0.isEmpty ? nil : $0 }
        if userToken == nil, !Self.isCatalogPath(path) {
            throw MusicKitException(name: "ERR_MISSING_USER_TOKEN", reason: "Missing Apple Music user token.")
        }
        guard let url = URL(string: "https://api.music.apple.com\(path)") else {
            throw MusicKitException(name: "ERR_INVALID_URL", reason: "Invalid Apple Music API path: \(path)")
        }

        var request = URLRequest(url: url)
        request.httpMethod = method
        request.httpBody = body
        request.setValue("Bearer \(developerToken)", forHTTPHeaderField: "Authorization")
        if body != nil {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        if let userToken {
            request.setValue(userToken, forHTTPHeaderField: "Music-User-Token")
        }

        let (data, response) = try await URLSession.shared.data(for: request)
        guard let httpResponse = response as? HTTPURLResponse,
              (200...299).contains(httpResponse.statusCode)
        else {
            let statusCode = (response as? HTTPURLResponse)?.statusCode ?? -1
            // Apple answers 404 for a collection it holds no members for. For a
            // caller that opted in, that is an empty collection rather than a
            // failed read.
            if allowNotFound, statusCode == 404 { return [:] }
            let body = String(data: data, encoding: .utf8) ?? "Unknown error"
            // 401 means the developer token is bad, which only a new build
            // fixes. 403 means the music-user token is, which a new user token
            // fixes. Neither is a transient API failure, so each gets a name.
            if statusCode == 401 {
                throw MusicKitException(
                    name: "ERR_APPLE_MUSIC_DEVELOPER_TOKEN",
                    reason: "Apple Music rejected the developer token (401): \(body)")
            }
            if statusCode == 403 {
                throw MusicKitException(
                    name: "ERR_APPLE_MUSIC_AUTH",
                    reason: "Apple Music rejected the credentials (403): \(body)")
            }
            throw MusicKitException(
                name: "ERR_APPLE_MUSIC_API",
                reason: "Apple Music API error (\(statusCode)): \(body)")
        }
        guard !data.isEmpty else { return [:] }
        guard let object = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            throw MusicKitException(name: "ERR_INVALID_RESPONSE", reason: "Invalid Apple Music API response.")
        }
        return object
    }

    /// What `.urlQueryAllowed` keeps but one query value must not: `&` and `=`
    /// split it, and `+` reads as a space.
    private static let queryValueAllowed: CharacterSet = {
        var allowed = CharacterSet.urlQueryAllowed
        allowed.remove(charactersIn: "&+=?#")
        return allowed
    }()

    /// `value` escaped for one query parameter, like a search term.
    private func queryValue(_ value: String) -> String {
        value.addingPercentEncoding(withAllowedCharacters: Self.queryValueAllowed) ?? value
    }

    private func resolveCatalogSongID(_ id: String) async throws -> String {
        guard id.hasPrefix("i.") else { return id }

        let encodedID = id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? id
        let response = try await makeAPIRequest(path: "/v1/me/library/songs/\(encodedID)")
        let song = (response["data"] as? [[String: Any]])?.first
        let attributes = song?["attributes"] as? [String: Any]
        let playParams = attributes?["playParams"] as? [String: Any]
        guard let catalogID = playParams?["catalogId"] as? String else {
            throw MusicKitException(
                name: "ERR_CATALOG_ID_UNAVAILABLE",
                reason: "No catalog ID is available for library song \(id).")
        }
        return catalogID
    }

    /// The same resolution as `resolveCatalogSongID`, generalized to any
    /// ratable resource type. Unlike songs, an album or playlist that is
    /// purely personal (never published to the catalog) has no catalog ID at
    /// all, so this can legitimately fail for a library-only playlist.
    private func resolveCatalogID(_ id: String, resourceKind: String) async throws -> String {
        guard isLibraryIdentifier(id) else { return id }

        let encodedID = id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? id
        let include = resourceKind == "albums" ? "?include=catalog" : ""
        let response = try await makeAPIRequest(path: "/v1/me/library/\(resourceKind)/\(encodedID)\(include)")
        let resource = (response["data"] as? [[String: Any]])?.first
        let attributes = resource?["attributes"] as? [String: Any]
        let playParams = attributes?["playParams"] as? [String: Any]
        let relationships = resource?["relationships"] as? [String: Any]
        let catalog = relationships?["catalog"] as? [String: Any]
        let catalogItems = catalog?["data"] as? [[String: Any]]
        guard let catalogID = (playParams?["catalogId"] ?? catalogItems?.first?["id"]) as? String else {
            throw MusicKitException(
                name: "ERR_CATALOG_ID_UNAVAILABLE",
                reason: "No catalog ID is available for library \(resourceKind) \(id).")
        }
        return catalogID
    }

    private func artworkURLString(from artwork: Artwork?, width: Int = 200, height: Int = 200) -> String {
        guard let url = artwork?.url(width: width, height: height) else { return "" }

        if let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https" {
            return url.absoluteString
        }

        guard
            url.scheme?.lowercased() == "musickit",
            let components = URLComponents(url: url, resolvingAgainstBaseURL: false),
            let assetPath = components.queryItems?.first(where: { $0.name == "aat" })?.value,
            !assetPath.isEmpty
        else {
            return ""
        }

        let encodedAssetPath = assetPath
            .split(separator: "/")
            .map { segment in
                String(segment).addingPercentEncoding(withAllowedCharacters: .urlPathAllowed)
                    ?? String(segment)
            }
            .joined(separator: "/")

        return "https://is1-ssl.mzstatic.com/image/thumb/\(encodedAssetPath)/\(width)x\(height)bb.jpg"
    }

    /// Apple's own representative color for an artwork, as `#rrggbb`. MusicKit
    /// hands it over as a `CGColor`; the raw API ships it as a bare hex string
    /// under `bgColor`. Both end up here so callers never see the difference.
    private func artworkColorHex(from artwork: Artwork?) -> String? {
        guard let color = artwork?.backgroundColor,
              let components = color.components,
              components.count >= 3
        else { return nil }

        let channel = { (value: CGFloat) in
            Int((max(0, min(1, value)) * 255).rounded())
        }
        return String(
            format: "#%02x%02x%02x",
            channel(components[0]), channel(components[1]), channel(components[2]))
    }

    /// The raw API counterpart. Apple writes `bgColor` without the leading `#`.
    private func artworkColorHex(_ artwork: [String: Any]?) -> String? {
        guard let raw = artwork?["bgColor"] as? String else { return nil }
        let trimmed = raw.hasPrefix("#") ? String(raw.dropFirst()) : raw
        guard trimmed.count == 6 || trimmed.count == 8 else { return nil }
        return "#" + trimmed.prefix(6)
    }

    /// Runs a MusicKit request. MusicKit throws its own error for an HTTP
    /// failure, which reaches JS as an opaque "MusicDataRequest.Error error 1",
    /// so it is rethrown the way the REST path reports it, "Apple Music API
    /// error (<status>)", with Apple's code and detail. JS then pauses on a
    /// 429 the same way for both. Anything else is rethrown unchanged.
    /// `onNotFound` answers a 404 instead, for a caller that has another way.
    private func musicKitResponse<T>(
        onNotFound: (() async throws -> T)? = nil,
        _ send: () async throws -> T
    ) async throws -> T {
        do {
            return try await send()
        } catch let error as MusicDataRequest.Error where error.status == 404 && onNotFound != nil {
            return try await onNotFound!()
        } catch let error as MusicDataRequest.Error {
            throw MusicKitException(
                name: "ERR_APPLE_MUSIC_API",
                reason: "Apple Music API error (\(error.status)): \(error.code) \(error.title). \(error.detailText)")
        }
    }

    private func formatSong(_ song: Song, playbackType: String) -> [String: Any] {
        let isLibrary = playbackType == "librarySong"
        var dict: [String: Any] = [
            "id": song.id.rawValue,
            "resourceKind": "song",
            "source": isLibrary ? "library" : "catalog",
            "playbackType": playbackType,
            "title": song.title,
            "artistName": song.artistName,
            "artworkUrl": artworkURLString(from: song.artwork, width: 200, height: 200),
            "artworkUrlLarge": artworkURLString(from: song.artwork, width: 1200, height: 1200)
        ]

        if let artworkColor = artworkColorHex(from: song.artwork) {
            dict["artworkColor"] = artworkColor
        }

        if isLibrary {
            dict["libraryId"] = song.id.rawValue
        } else {
            dict["catalogId"] = song.id.rawValue
        }

        if let albumTitle = song.albumTitle {
            dict["albumName"] = albumTitle
        }
        if let duration = song.duration {
            dict["songDuration"] = duration
        }
        if let previewURL = song.previewAssets?.first?.url {
            dict["previewUrl"] = previewURL.absoluteString
        }
        if let albumId = song.albums?.first?.id.rawValue {
            dict["albumID"] = albumId
        }
        if let artistId = song.artists?.first?.id.rawValue {
            dict["artistId"] = artistId
        }
        if !song.genreNames.isEmpty {
            dict["genres"] = song.genreNames
        }
        if let date = song.releaseDate {
            dict["releaseDate"] = date.timeIntervalSince1970 * 1000
        }
        if let url = song.url {
            dict["shareUrl"] = url.absoluteString
        }
        if song.contentRating == .explicit {
            dict["isExplicit"] = true
        }

        return dict
    }

    private func formatAlbum(_ album: Album) -> [String: Any] {
        var result: [String: Any] = [
            "id": album.id.rawValue,
            "catalogId": album.id.rawValue,
            "resourceKind": "album",
            "source": "catalog",
            "playbackType": "album",
            "title": album.title,
            "artistName": album.artistName,
            "artworkUrl": artworkURLString(from: album.artwork),
            "artworkUrlLarge": artworkURLString(from: album.artwork, width: 1200, height: 1200),
        ]
        if let artworkColor = artworkColorHex(from: album.artwork) {
            result["artworkColor"] = artworkColor
        }
        if album.contentRating == .explicit {
            result["isExplicit"] = true
        }
        if let date = album.releaseDate {
            result["releaseDate"] = date.timeIntervalSince1970 * 1000
        }
        return result
    }

    private func formatArtist(_ artist: Artist) -> [String: Any] {
        var result: [String: Any] = [
            "id": artist.id.rawValue,
            "catalogId": artist.id.rawValue,
            "name": artist.name,
            "source": "catalog",
            "artworkUrl": artworkURLString(from: artist.artwork),
        ]
        if let artworkColor = artworkColorHex(from: artist.artwork) {
            result["artworkColor"] = artworkColor
        }
        return result
    }

    private func formatPlaylist(_ playlist: Playlist, source: String) -> [String: Any] {
        var result: [String: Any] = [
            "id": playlist.id.rawValue,
            "resourceKind": "playlist",
            "source": source,
            "playbackType": "playlist",
            "title": playlist.name,
            "artworkUrl": artworkURLString(from: playlist.artwork),
            "artworkUrlLarge": artworkURLString(from: playlist.artwork, width: 1200, height: 1200),
        ]
        if source == "library" {
            result["libraryId"] = playlist.id.rawValue
        } else {
            result["catalogId"] = playlist.id.rawValue
        }
        if let curatorName = playlist.curatorName {
            result["artistName"] = curatorName
        }
        if let artworkColor = artworkColorHex(from: playlist.artwork) {
            result["artworkColor"] = artworkColor
        }
        return result
    }

    private func formatAPIResource(_ item: [String: Any]) -> [String: Any] {
        let attributes = item["attributes"] as? [String: Any] ?? [:]
        let playParams = attributes["playParams"] as? [String: Any] ?? [:]
        let type = (item["type"] as? String ?? "songs").lowercased()
        let source = type.hasPrefix("library-") ? "library" : "catalog"
        let resourceKind: String
        let playbackType: String
        if type.contains("playlist") {
            resourceKind = "playlist"
            playbackType = "playlist"
        } else if type.contains("album") {
            resourceKind = "album"
            playbackType = "album"
        } else {
            resourceKind = "song"
            playbackType = source == "library" && playParams["catalogId"] == nil
                ? "librarySong" : "song"
        }

        let resourceID = item["id"] as? String ?? ""
        let relationships = item["relationships"] as? [String: Any]
        let catalog = relationships?["catalog"] as? [String: Any]
        let catalogItems = catalog?["data"] as? [[String: Any]]
        let catalogAttributes = catalogItems?.first?["attributes"] as? [String: Any]
        let catalogID = (playParams["catalogId"] ?? playParams["globalId"]) as? String
            ?? (resourceKind == "album" ? catalogItems?.first?["id"] as? String : nil)
        let playableID = catalogID ?? resourceID
        var result: [String: Any] = [
            "id": playableID,
            "resourceKind": resourceKind,
            "source": source,
            "playbackType": playbackType,
            "title": attributes["name"] as? String ?? "Unknown Title",
        ]

        if source == "library" {
            result["libraryId"] = resourceID
        }
        if let catalogID {
            result["catalogId"] = catalogID
        } else if source == "catalog" {
            result["catalogId"] = resourceID
        }
        if let isFavorite = (attributes["inFavorites"] ?? catalogAttributes?["inFavorites"]) as? Bool {
            result["isFavorite"] = isFavorite
        }
        if let artistName = attributes["artistName"] as? String {
            result["artistName"] = artistName
        } else if let curatorName = attributes["curatorName"] as? String {
            result["artistName"] = curatorName
        }
        if let albumName = attributes["albumName"] as? String {
            result["albumName"] = albumName
        }
        if attributes["contentRating"] as? String == "explicit" {
            result["isExplicit"] = true
        }
        if let genres = attributes["genreNames"] as? [String] {
            result["genres"] = genres
        }
        if let shareURL = attributes["url"] as? String, !shareURL.isEmpty {
            result["shareUrl"] = shareURL
        }
        if let duration = attributes["durationInMillis"] as? NSNumber {
            result["songDuration"] = duration.doubleValue / 1000
        }
        if let previews = attributes["previews"] as? [[String: Any]],
           let previewURL = previews.first?["url"] as? String,
           !previewURL.isEmpty
        {
            result["previewUrl"] = previewURL
        }

        if let artwork = attributes["artwork"] as? [String: Any] {
            if let template = artwork["url"] as? String {
                result["artworkUrl"] = artworkURL(template, width: 200, height: 200)
                result["artworkUrlLarge"] = artworkURL(template, width: 1200, height: 1200)
            }
            if let artworkColor = artworkColorHex(artwork) {
                result["artworkColor"] = artworkColor
            }
        }

        if let releaseDate = (attributes["releaseDate"] ?? catalogAttributes?["releaseDate"]) as? String,
           let date = Self.releaseDateFormatter.date(from: releaseDate)
        {
            result["releaseDate"] = date.timeIntervalSince1970 * 1000
        }

        let albums = relationships?["albums"] as? [String: Any]
        let albumData = albums?["data"] as? [[String: Any]]
        if let albumID = albumData?.first?["id"] as? String {
            result["albumID"] = albumID
        }
        let artists = relationships?["artists"] as? [String: Any]
        let artistData = artists?["data"] as? [[String: Any]]
        if let artistID = artistData?.first?["id"] as? String {
            result["artistId"] = artistID
        }
        return result
    }

    /// One artist from the raw API, catalog or library. A library artist carries
    /// its catalog equivalent under the `catalog` relationship when Apple knows
    /// of one; `id` prefers that catalog ID so callers can open the artist
    /// screen without a second round trip.
    private func formatAPIArtist(_ item: [String: Any]) -> [String: Any] {
        let attributes = item["attributes"] as? [String: Any] ?? [:]
        let type = (item["type"] as? String ?? "artists").lowercased()
        let source = type.hasPrefix("library-") ? "library" : "catalog"
        let rawID = item["id"] as? String ?? ""

        let relationships = item["relationships"] as? [String: Any]
        let catalog = relationships?["catalog"] as? [String: Any]
        let catalogData = catalog?["data"] as? [[String: Any]]
        let catalogID = source == "library"
            ? catalogData?.first?["id"] as? String
            : rawID

        var result: [String: Any] = [
            "id": catalogID ?? rawID,
            "name": attributes["name"] as? String ?? "Unknown Artist",
            "source": source,
        ]
        if let catalogID { result["catalogId"] = catalogID }
        if source == "library" { result["libraryId"] = rawID }

        // Library artists have no artwork of their own. The catalog artist the
        // relationship points at usually does.
        let artworkAttributes = (catalogData?.first?["attributes"] as? [String: Any]) ?? attributes
        if let artwork = artworkAttributes["artwork"] as? [String: Any] {
            if let template = artwork["url"] as? String {
                result["artworkUrl"] = artworkURL(template, width: 200, height: 200)
            }
            if let artworkColor = artworkColorHex(artwork) {
                result["artworkColor"] = artworkColor
            }
        }
        return result
    }

    /// Apple's short blurb, tags stripped. `short` when present, otherwise `standard`.
    private func editorialNote(_ attributes: [String: Any]) -> String? {
        guard let notes = attributes["editorialNotes"] as? [String: Any] else { return nil }
        let raw = (notes["short"] as? String).flatMap { $0.isEmpty ? nil : $0 }
            ?? (notes["standard"] as? String).flatMap { $0.isEmpty ? nil : $0 }
        guard let raw else { return nil }
        let stripped = raw.replacingOccurrences(
            of: "<[^>]+>",
            with: " ",
            options: .regularExpression
        )
        let decoded = stripped
            .replacingOccurrences(of: "&amp;", with: "&")
            .replacingOccurrences(of: "&nbsp;", with: " ")
            .replacingOccurrences(of: "&quot;", with: "\"")
            .replacingOccurrences(of: "&#39;", with: "'")
            .replacingOccurrences(of: "&apos;", with: "'")
        let text = decoded.replacingOccurrences(
            of: "\\s+",
            with: " ",
            options: .regularExpression
        ).trimmingCharacters(in: .whitespacesAndNewlines)
        return text.isEmpty ? nil : text
    }

    private func artworkURL(_ template: String, width: Int, height: Int) -> String {
        template
            .replacingOccurrences(of: "{w}", with: String(width))
            .replacingOccurrences(of: "{h}", with: String(height))
    }

    /// The `offset` Apple puts on a paging `next` path, when there is one.
    private func nextOffset(from next: String?) -> Int? {
        guard let next,
              let components = URLComponents(string: next),
              let offset = components.queryItems?.first(where: { $0.name == "offset" })?.value
        else { return nil }
        return Int(offset)
    }

    private func collectionResult(_ response: [String: Any]) -> [String: Any] {
        pagedResult(response, format: formatAPIResource)
    }

    /// The artist counterpart to `collectionResult`. Same paging, different rows.
    private func artistCollectionResult(_ response: [String: Any]) -> [String: Any] {
        pagedResult(response, format: formatAPIArtist)
    }

    private func pagedResult(
        _ response: [String: Any],
        format: ([String: Any]) -> [String: Any]
    ) -> [String: Any] {
        let data = response["data"] as? [[String: Any]] ?? []
        let next = response["next"] as? String
        var result: [String: Any] = [
            "items": data.map(format),
            "hasNextPage": !(next?.isEmpty ?? true),
        ]
        if let offset = nextOffset(from: next) {
            result["nextOffset"] = offset
        }
        return result
    }

    private func collectionResult(
        _ response: MusicLibraryResponse<Song>,
        offset: Int
    ) async -> [String: Any] {
        let songs = Array(response.items)
        let libraryIDs = songs.map(\.id.rawValue)
        var formattedByLibraryID: [String: [String: Any]] = [:]

        // Preserve the existing REST representation when possible so playback,
        // catalog identifiers, and already-applied tags remain compatible.
        if !libraryIDs.isEmpty {
            let encodedIDs = libraryIDs
                .map {
                    self.queryValue($0)
                }
                .joined(separator: ",")

            do {
                let apiResponse = try await makeAPIRequest(
                    path: "/v1/me/library/songs?ids=\(encodedIDs)&include=albums")
                for item in apiResponse["data"] as? [[String: Any]] ?? [] {
                    guard let libraryID = item["id"] as? String else { continue }
                    formattedByLibraryID[libraryID] = formatAPIResource(item)
                }
            } catch {
                // Enrichment is optional: native MusicLibraryRequest data is
                // sufficient to render and play the library page.
                NSLog("AppleMusicKit: library song enrichment failed: %@", error.localizedDescription)
            }
        }

        let items = songs.map { song -> [String: Any] in
            var item = formattedByLibraryID[song.id.rawValue]
                ?? formatSong(song, playbackType: "librarySong")

            // A library row keeps its library identity even when optional REST
            // enrichment resolves a catalog identifier. Playback has its own
            // explicit identifier so hydration success cannot change list keys.
            item["id"] = song.id.rawValue
            item["libraryId"] = song.id.rawValue
            item["source"] = "library"
            if let catalogID = item["catalogId"] as? String {
                item["playbackId"] = catalogID
                item["playbackType"] = "song"
            } else {
                item["playbackId"] = song.id.rawValue
                item["playbackType"] = "librarySong"
            }

            if let libraryAddedDate = song.libraryAddedDate {
                item["libraryAddedDate"] = libraryAddedDate.timeIntervalSince1970 * 1000
            }

            return item
        }

        var result: [String: Any] = [
            "items": items,
            "hasNextPage": response.items.hasNextBatch,
        ]
        if response.items.hasNextBatch {
            result["nextOffset"] = offset + items.count
        }
        return result
    }

    /// The `limit` and `offset` query pair for a paged Apple Music REST read.
    private func pageQuery(_ options: some PagedOptions) -> String {
        let page = options.clamped()
        return "limit=\(page.limit)&offset=\(page.offset)"
    }

    /// A fresh music-user token for access already granted, as an auth result.
    private func fetchUserToken(developerToken: String) async -> [String: String] {
        guard !developerToken.isEmpty else { return ["status": "authorized"] }
        do {
            // MusicKit owns user-token acquisition on Apple platforms.
            // StoreKit's requestUserToken API is deprecated and was
            // returning SKError.clientInvalid after token renewal.
            let provider = StaticDeveloperTokenProvider(token: developerToken)
            MusicDataRequest.tokenProvider = provider
            let userToken = try await provider.userToken(
                for: developerToken,
                options: [.ignoreCache]
            )
            self.userToken = userToken
            return ["status": "authorized", "userToken": userToken]
        } catch {
            return [
                "status": "failed",
                "error": "Apple Music couldn't connect. Check your connection and try again."
            ]
        }
    }

    private static func statusName(_ status: MusicAuthorization.Status) -> String {
        switch status {
        case .authorized: return "authorized"
        case .denied: return "denied"
        case .restricted: return "restricted"
        case .notDetermined: return "notDetermined"
        @unknown default: return "unknown"
        }
    }

    private static func isCatalogPath(_ path: String) -> Bool {
        path.hasPrefix("/v1/catalog/") || path.hasPrefix("/v1/storefronts/")
    }

    /// The store used when the device region has none.
    private static let fallbackStorefront = "us"

    /// The device region's storefront if Apple has one, else the US store. A
    /// region that is not two letters (like "419") or that Apple answers 404
    /// for falls back; any other failure throws, so it is not cached.
    private func regionStorefrontID() async throws -> String {
        guard let region = Locale.current.region?.identifier.lowercased(),
              region.count == 2,
              region.allSatisfy({ $0.isASCII && $0.isLetter })
        else { return Self.fallbackStorefront }
        let response = try await makeAPIRequest(
            path: "/v1/storefronts/\(region)", allowNotFound: true)
        return response.isEmpty ? Self.fallbackStorefront : region
    }

    /// The most spotlights one recommendations read returns, the most the
    /// backend queues at once.
    private static let maxRecommendations = 5

    /// Up to five songs and artists from `/v1/me/recommendations`. An album or
    /// playlist becomes one random song from its first track page, or, one
    /// time in three, that song's artist. Stations are skipped. It returns as
    /// soon as it has five, so later rows cost no catalog reads. Track fetches
    /// stop after a dozen so a long list does not stampede Apple.
    private func recommendationSpotlights() async throws -> [[String: Any]] {
        let response = try await makeAPIRequest(path: "/v1/me/recommendations")
        let groups = response["data"] as? [[String: Any]] ?? []
        var out: [[String: Any]] = []
        var seen = Set<String>()
        var fetches = 0
        for group in groups {
            let relationships = group["relationships"] as? [String: Any]
            let contents = relationships?["contents"] as? [String: Any]
            let items = contents?["data"] as? [[String: Any]] ?? []
            for item in items {
                if out.count >= Self.maxRecommendations { return out }
                guard let id = item["id"] as? String, !id.isEmpty else { continue }
                switch item["type"] as? String {
                case "songs":
                    var name = self.resourceName(item)
                    if name == nil {
                        name = await self.catalogResourceName(kind: "songs", id: id)
                    }
                    self.appendRecommendation(&out, seen: &seen, type: "song", id: id, name: name)
                case "artists":
                    var name = self.resourceName(item)
                    if name == nil {
                        name = await self.catalogResourceName(kind: "artists", id: id)
                    }
                    self.appendRecommendation(&out, seen: &seen, type: "artist", id: id, name: name)
                case "albums", "playlists":
                    if fetches >= 12 { continue }
                    fetches += 1
                    let resource = item["type"] as? String ?? ""
                    if let track = try await self.randomCatalogTrack(resource: resource, id: id) {
                        if Int.random(in: 0..<3) == 0,
                           let artist = await self.catalogArtist(songId: track.id) {
                            self.appendRecommendation(
                                &out, seen: &seen, type: "artist", id: artist.id, name: artist.name)
                        } else {
                            self.appendRecommendation(
                                &out, seen: &seen, type: "song", id: track.id, name: track.name)
                        }
                    }
                default:
                    continue
                }
            }
        }
        return out
    }

    private func appendRecommendation(
        _ out: inout [[String: Any]],
        seen: inout Set<String>,
        type: String,
        id: String,
        name: String?
    ) {
        if seen.insert("\(type):\(id)").inserted {
            var row: [String: Any] = ["type": type, "id": id]
            if let name, !name.isEmpty {
                row["name"] = name
            }
            out.append(row)
        }
    }

    /// "Title by Artist" for a song, or the name alone for an artist. `nil`
    /// when this resource did not include attributes.
    private func resourceName(_ item: [String: Any]) -> String? {
        let attributes = item["attributes"] as? [String: Any]
        guard let name = attributes?["name"] as? String, !name.isEmpty else { return nil }
        if let artist = attributes?["artistName"] as? String, !artist.isEmpty {
            return "\(name) by \(artist)"
        }
        return name
    }

    /// One catalog read for a song or artist whose recommendation row had no name.
    private func catalogResourceName(kind: String, id: String) async -> String? {
        guard let storefront = try? await currentStorefrontID() else { return nil }
        let encoded = id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? id
        guard let response = try? await makeAPIRequest(
            path: "/v1/catalog/\(storefront)/\(kind)/\(encoded)",
            allowNotFound: true),
              let item = (response["data"] as? [[String: Any]])?.first
        else { return nil }
        return resourceName(item)
    }

    /// One song from the first page of a catalog album or playlist. `nil`
    /// when Apple has no tracks, including a 404.
    private func randomCatalogTrack(resource: String, id: String) async throws -> (id: String, name: String?)? {
        let storefront = try await currentStorefrontID()
        let encoded = id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? id
        let response = try await makeAPIRequest(
            path: "/v1/catalog/\(storefront)/\(resource)/\(encoded)/tracks?limit=25",
            allowNotFound: true)
        let tracks = (response["data"] as? [[String: Any]] ?? []).filter { track in
            guard let type = track["type"] as? String else { return true }
            return type == "songs"
        }
        guard let track = tracks.randomElement(),
              let songId = track["id"] as? String, !songId.isEmpty
        else { return nil }
        return (songId, resourceName(track))
    }

    /// The first artist on a catalog song, for the one-in-three album and
    /// playlist pick that keeps the artist instead of the song.
    private func catalogArtist(songId: String) async -> (id: String, name: String?)? {
        guard let storefront = try? await currentStorefrontID() else { return nil }
        let encoded = songId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? songId
        guard let response = try? await makeAPIRequest(
            path: "/v1/catalog/\(storefront)/songs/\(encoded)?include=artists",
            allowNotFound: true),
              let song = (response["data"] as? [[String: Any]])?.first
        else { return nil }
        let included = response["included"] as? [[String: Any]] ?? []
        return artist(of: song, included: included)
    }

    /// The song's first artist. The name comes from the relationship when Apple
    /// inlined it, otherwise from the `included` list.
    private func artist(
        of song: [String: Any], included: [[String: Any]]
    ) -> (id: String, name: String?)? {
        let relationships = song["relationships"] as? [String: Any]
        let artists = relationships?["artists"] as? [String: Any]
        guard let data = (artists?["data"] as? [[String: Any]])?.first,
              let id = data["id"] as? String, !id.isEmpty
        else { return nil }
        if let name = (data["attributes"] as? [String: Any])?["name"] as? String, !name.isEmpty {
            return (id, name)
        }
        let match = included.first {
            ($0["id"] as? String) == id && ($0["type"] as? String) == "artists"
        }
        return (id, match.flatMap(resourceName))
    }

    /// Whether there is a music-user token, so MusicKit's own requests work.
    /// Without one, catalog reads go through REST on the developer token.
    private var hasUserToken: Bool {
        !(userToken ?? "").isEmpty
    }

    /// The user's storefront, or with no user token, the device's region.
    private func currentStorefrontID() async throws -> String {
        if let storefrontID { return storefrontID }
        guard hasUserToken else {
            let region = try await regionStorefrontID()
            storefrontID = region
            return region
        }
        let response = try await makeAPIRequest(path: "/v1/me/storefront")
        guard let id = (response["data"] as? [[String: Any]])?.first?["id"] as? String,
              !id.isEmpty
        else {
            throw MusicKitException(
                name: "ERR_STOREFRONT_UNAVAILABLE",
                reason: "Apple Music did not return a storefront for the current user.")
        }
        storefrontID = id
        return id
    }

    private static let releaseDateFormatter: DateFormatter = {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.calendar = Calendar(identifier: .gregorian)
        formatter.timeZone = TimeZone(secondsFromGMT: 0)
        formatter.dateFormat = "yyyy-MM-dd"
        return formatter
    }()

    @available(iOS 15.0, *)
    /// Catalog search over REST, in the same shape as the MusicKit path.
    private func catalogSearchREST(
        query: String, types: Set<String>, limit: Int, offset: Int
    ) async throws -> [String: Any] {
        let storefront = try await currentStorefrontID()
        let term = self.queryValue(query)
        let kinds = ["songs", "albums", "artists"].filter { types.contains($0) }
        let response = try await makeAPIRequest(
            path: "/v1/catalog/\(storefront)/search?term=\(term)&types=\(kinds.joined(separator: ","))&limit=\(limit)&offset=\(offset)")
        let results = response["results"] as? [String: Any] ?? [:]

        var result: [String: Any] = [
            "songs": [], "albums": [], "artists": [],
            "hasNextSongs": false, "hasNextAlbums": false, "hasNextArtists": false,
        ]
        for kind in kinds {
            let group = results[kind] as? [String: Any] ?? [:]
            let data = group["data"] as? [[String: Any]] ?? []
            let hasNext = group["next"] != nil
            let suffix = kind.prefix(1).uppercased() + kind.dropFirst()
            result[kind] = kind == "artists" ? data.map(formatAPIArtist) : data.map(formatAPIResource)
            result["hasNext\(suffix)"] = hasNext
            if kind == "songs", hasNext {
                result["nextSongsOffset"] = offset + data.count
            }
        }
        return result
    }

    /// Catalog songs by id over REST, in the same shape as the MusicKit path.
    private func catalogSongsREST(_ ids: [String]) async throws -> [[String: Any]] {
        try await catalogSongResourcesREST(ids, include: "albums,artists")
            .map(formatAPIResource)
    }

    /// Raw catalog song resources by id, skipping any Apple does not have.
    /// Apple takes 300 ids a request, and answers 404 when it has none of
    /// them, which is no songs rather than a failure.
    private func catalogSongResourcesREST(
        _ ids: [String],
        include: String? = nil
    ) async throws -> [[String: Any]] {
        let storefront = try await currentStorefrontID()
        let includeQuery = include.map { "&include=\($0)" } ?? ""
        var resources: [[String: Any]] = []
        for batchStart in stride(from: 0, to: ids.count, by: 300) {
            let encodedIds = ids[batchStart..<min(batchStart + 300, ids.count)]
                .map { self.queryValue($0) }
                .joined(separator: ",")
            let response = try await makeAPIRequest(
                path: "/v1/catalog/\(storefront)/songs?ids=\(encodedIds)\(includeQuery)",
                allowNotFound: true)
            resources.append(contentsOf: response["data"] as? [[String: Any]] ?? [])
        }
        return resources
    }

    /// Catalog songs for `ids`, in no particular order, skipping any Apple no
    /// longer has or this storefront does not carry. MusicKit fails the whole
    /// request over one of those with a 404, so on a 404 the REST lookup finds
    /// which ids are left and MusicKit is asked for just those.
    @available(iOS 15.0, *)
    private func catalogSongs(
        _ ids: [String],
        properties: [PartialMusicAsyncProperty<Song>] = []
    ) async throws -> [Song] {
        guard !ids.isEmpty else { return [] }
        var request = MusicCatalogResourceRequest<Song>(
            matching: \.id, memberOf: ids.map { MusicItemID($0) })
        request.properties = properties
        return try await musicKitResponse(onNotFound: {
            let found = try await self.catalogSongResourcesREST(ids)
                .compactMap { $0["id"] as? String }
            // fewer ids each time, so this always ends
            guard !found.isEmpty, found.count < ids.count else { return [] }
            return try await self.catalogSongs(found, properties: properties)
        }) { [request] in
            Array(try await request.response().items)
        }
    }

    private func playbackSnapshot() -> [String: Any] {
        let player = ApplicationMusicPlayer.shared
        let rawProgress = player.playbackTime
        // Compared rather than named: `MusicPlayer` is ambiguous for type
        // lookup here, so let the compiler infer both mode types.
        let repeatMode: String
        switch player.state.repeatMode {
        case .one: repeatMode = "one"
        case .all: repeatMode = "all"
        default: repeatMode = "off"
        }
        var snapshot: [String: Any] = [
            "isPlaying": player.state.playbackStatus == .playing,
            "isLoading": false,
            "progress": rawProgress.isFinite ? max(0, rawProgress) : 0,
            "shuffleMode": player.state.shuffleMode == .songs ? "songs" : "off",
            "repeatMode": repeatMode
        ]

        guard let item = player.queue.currentEntry?.item else { return snapshot }

        switch item {
        case .song(let song):
            let playbackType = song.id.rawValue.hasPrefix("i.") ? "librarySong" : "song"
            let track = formatSong(song, playbackType: playbackType)
            snapshot["currentTrack"] = track
            if let duration = song.duration {
                snapshot["duration"] = duration
            }
        case .musicVideo:
            break
        @unknown default:
            break
        }

        return snapshot
    }

    @available(iOS 16.0, *)
    private func songsForQueue(_ ids: [String], types: [String]) async throws -> [Song] {
        let queueItems = ids.enumerated().map { index, id in
            (id: id, type: types.indices.contains(index) ? types[index] : "song")
        }
        let libraryIDs = queueItems.filter { $0.type == "librarySong" }.map(\.id)
        let catalogIDs = queueItems.filter { $0.type != "librarySong" }.map(\.id)
        var songsByID: [String: Song] = [:]

        if !libraryIDs.isEmpty {
            for song in try await librarySongs(libraryIDs) {
                songsByID[song.id.rawValue] = song
            }
        }

        for song in try await catalogSongs(catalogIDs) {
            songsByID[song.id.rawValue] = song
        }

        return ids.compactMap { songsByID[$0] }
    }

    @available(iOS 16.0, *)
    private func librarySongs(_ ids: [String]) async throws -> [Song] {
        var results: [Song] = []
        for batchStart in stride(from: 0, to: ids.count, by: 100) {
            let batchEnd = min(batchStart + 100, ids.count)
            let batchIDs = ids[batchStart..<batchEnd].map { MusicItemID($0) }
            var request = MusicLibraryRequest<Song>()
            request.filter(matching: \.id, memberOf: batchIDs)
            request.limit = batchIDs.count
            let response = try await request.response()
            results.append(contentsOf: response.items)
        }
        return results
    }

    @available(iOS 16.0, *)
    private func formattedLibrarySongs(_ ids: [String]) async throws -> [[String: Any]] {
        try await librarySongs(ids).map {
            formatSong($0, playbackType: "librarySong")
        }
    }

    /// Position of the entry that is playing inside the whole queue, which is
    /// the index space every queue command here takes.
    @available(iOS 16.0, *)
    private func currentQueueIndex() -> Int? {
        let queue = ApplicationMusicPlayer.shared.queue
        guard let current = queue.currentEntry else { return nil }
        return queue.entries.firstIndex(where: { $0.id == current.id })
    }

    /// Runs a skip with repeat one lifted, then puts it back. A press of back or
    /// forward should always move to another song, whatever the repeat mode.
    private func skipIgnoringRepeatOne(_ skip: () async throws -> Void) async throws {
        guard #available(iOS 16.0, *) else { return try await skip() }
        let state = ApplicationMusicPlayer.shared.state
        let mode = state.repeatMode
        guard mode == .one else { return try await skip() }
        state.repeatMode = MusicKit.MusicPlayer.RepeatMode.none
        defer { state.repeatMode = mode }
        try await skip()
    }

    @available(iOS 16.0, *)
    private func replaceSongPlaybackQueue(
        ids: [String],
        types: [String],
        startIndex: Int
    ) async throws {
        let songs = try await songsForQueue(ids, types: types)
        guard !songs.isEmpty else {
            throw MusicKitException(name: "ERR_NOT_FOUND", reason: "No queue songs were found.")
        }
        // `songsForQueue` drops ids it could not resolve, so `startIndex`, which
        // addresses the caller's list, cannot be used as a position here. Look
        // up the id it points at and find that song in what actually resolved.
        let requestedID = ids.indices.contains(startIndex) ? ids[startIndex] : ids.first
        let startingSong =
            songs.first(where: { $0.id.rawValue == requestedID }) ?? songs[0]
        ApplicationMusicPlayer.shared.queue = ApplicationMusicPlayer.Queue(
            for: songs,
            startingAt: startingSong)
    }

    @available(iOS 16.0, *)
    private func appendSongPlaybackQueue(ids: [String], types: [String]) async throws {
        let songs = try await songsForQueue(ids, types: types)
        if !songs.isEmpty {
            try await ApplicationMusicPlayer.shared.queue.insert(songs, position: .tail)
        }
    }

    public func definition() -> ModuleDefinition {
        Name("AppleMusicKit")

        AsyncFunction("authorize") { (developerToken: String) async throws -> [String: String] in
            guard #available(iOS 15.1, *) else {
                throw MusicKitException(
                    name: "ERR_UNSUPPORTED", reason: "Apple MusicKit requires iOS 15.1+.")
            }

            self.developerToken = developerToken
            let status = await MusicAuthorization.request()
            guard status == .authorized else { return ["status": Self.statusName(status)] }
            return await self.fetchUserToken(developerToken: developerToken)
        }

        // A new music-user token without any UI. Only when access is already
        // granted: asking MusicAuthorization while it is undetermined would
        // pop the system prompt in the middle of whatever the user is doing.
        AsyncFunction("refreshUserToken") { (developerToken: String) async -> [String: String] in
            let status = MusicAuthorization.currentStatus
            guard status == .authorized else { return ["status": Self.statusName(status)] }
            self.developerToken = developerToken
            return await self.fetchUserToken(developerToken: developerToken)
        }

        // Whether this Apple Music account can play full songs. Without a
        // subscription Apple only allows previews. Needs access granted.
        AsyncFunction("getSubscription") { () async throws -> [String: Bool] in
            guard MusicAuthorization.currentStatus == .authorized else {
                return ["canPlayCatalogContent": false]
            }
            let subscription = try await MusicSubscription.current
            return ["canPlayCatalogContent": subscription.canPlayCatalogContent]
        }

        AsyncFunction("setTokens") { (developerToken: String, userToken: String?) -> Void in
            // The default provider only works when the MusicKit App Service is
            // enabled for this bundle ID. Supplying the app's already-configured
            // developer token keeps native catalog requests authenticated even
            // when automatic token generation is unavailable.
            self.developerToken = developerToken
            self.userToken = userToken
            self.storefrontID = nil
            guard !developerToken.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
                return
            }
            MusicDataRequest.tokenProvider = StaticDeveloperTokenProvider(token: developerToken)
        }

        AsyncFunction("play") { () async throws -> Void in
            guard #available(iOS 15.0, *) else { return }
            try await ApplicationMusicPlayer.shared.play()
        }

        AsyncFunction("pause") { () -> Void in
            guard #available(iOS 15.0, *) else { return }
            ApplicationMusicPlayer.shared.pause()
        }

        // stops and empties the queue, so the snapshot has no current track
        AsyncFunction("stop") { () -> Void in
            guard #available(iOS 15.0, *) else { return }
            ApplicationMusicPlayer.shared.stop()
            ApplicationMusicPlayer.shared.queue = []
        }


        AsyncFunction("togglePlayerState") { () async throws -> Void in
            guard #available(iOS 15.0, *) else { return }
            if ApplicationMusicPlayer.shared.state.playbackStatus == .playing {
                ApplicationMusicPlayer.shared.pause()
            } else {
                try await ApplicationMusicPlayer.shared.play()
            }
        }

        AsyncFunction("getPlaybackSnapshot") { () -> [String: Any] in
            guard #available(iOS 15.0, *) else {
                return ["isPlaying": false, "isLoading": false, "progress": 0]
            }
            return playbackSnapshot()
        }

        AsyncFunction("skipToNextEntry") { () async throws -> Void in
            guard #available(iOS 15.0, *) else { return }
            try await self.skipIgnoringRepeatOne {
                try await ApplicationMusicPlayer.shared.skipToNextEntry()
            }
        }

        AsyncFunction("skipToPreviousEntry") { () async throws -> Void in
            guard #available(iOS 15.0, *) else { return }
            try await self.skipIgnoringRepeatOne {
                try await ApplicationMusicPlayer.shared.skipToPreviousEntry()
            }
        }

        AsyncFunction("restartCurrentEntry") { () -> Void in
            guard #available(iOS 15.0, *) else { return }
            ApplicationMusicPlayer.shared.restartCurrentEntry()
        }

        AsyncFunction("seekToTime") { (time: Double) -> Void in
            guard #available(iOS 15.0, *) else { return }
            ApplicationMusicPlayer.shared.playbackTime = time
        }

        AsyncFunction("catalogSearch") {
            (query: String, types: [String], requestedLimit: Int, requestedOffset: Int) async throws -> [String: Any] in
            guard #available(iOS 15.0, *) else {
                throw MusicKitException(name: "ERR_UNSUPPORTED", reason: "Requires iOS 15.0+")
            }

            let requestedTypes = Set(types.map { $0.lowercased() })
            let limit = min(25, max(1, requestedLimit))
            let offset = max(0, requestedOffset)

            // Passing a result type the caller did not ask for can make MusicKit
            // fail while decoding it, so the request carries exactly the
            // requested types (as Android does) and nothing more. An empty set
            // means an empty result rather than "everything".
            var searchTypes: [any MusicCatalogSearchable.Type] = []
            if requestedTypes.contains("songs") { searchTypes.append(Song.self) }
            if requestedTypes.contains("albums") { searchTypes.append(Album.self) }
            if requestedTypes.contains("artists") { searchTypes.append(Artist.self) }

            var result: [String: Any] = [
                "songs": [],
                "albums": [],
                "artists": [],
                "hasNextSongs": false,
                "hasNextAlbums": false,
                "hasNextArtists": false,
            ]
            guard !searchTypes.isEmpty else { return result }

            guard self.hasUserToken else {
                return try await self.catalogSearchREST(
                    query: query, types: requestedTypes, limit: limit, offset: offset)
            }

            var request = MusicCatalogSearchRequest(term: query, types: searchTypes)
            request.limit = limit
            request.offset = offset
            let response = try await self.musicKitResponse { [request] in
                try await request.response()
            }

            if requestedTypes.contains("songs") {
                result["songs"] = response.songs.map { formatSong($0, playbackType: "song") }
                result["hasNextSongs"] = response.songs.hasNextBatch
                if response.songs.hasNextBatch {
                    result["nextSongsOffset"] = offset + response.songs.count
                }
            }
            if requestedTypes.contains("albums") {
                result["albums"] = response.albums.map(formatAlbum)
                result["hasNextAlbums"] = response.albums.hasNextBatch
            }
            if requestedTypes.contains("artists") {
                result["artists"] = response.artists.map(formatArtist)
                result["hasNextArtists"] = response.artists.hasNextBatch
            }
            return result
        }

        AsyncFunction("getSongInfo") { (ids: [String]) async throws -> [[String: Any]] in
            guard #available(iOS 15.0, *) else {
                throw MusicKitException(name: "ERR_UNSUPPORTED", reason: "Requires iOS 15.0+")
            }

            if ids.isEmpty { return [] }

            let libraryIds = ids.filter { $0.hasPrefix("i.") }
            let catalogIds = ids.filter { !$0.hasPrefix("i.") }

            var fetchedResults: [[String: Any]] = []

            // Fetch Library Songs
            if !libraryIds.isEmpty {
                if #available(iOS 16.0, *) {
                    fetchedResults.append(
                        contentsOf: try await self.formattedLibrarySongs(libraryIds))
                } else {
                    throw MusicKitException(name: "ERR_UNSUPPORTED", reason: "iOS 16.0+ required for library songs.")
                }
            }

            // Fetch Catalog Songs
            if !catalogIds.isEmpty, !self.hasUserToken {
                fetchedResults.append(contentsOf: try await self.catalogSongsREST(catalogIds))
            } else if !catalogIds.isEmpty {
                // albums and artists are not loaded by default, and albumID and
                // artistId are read off them
                let songs = try await self.catalogSongs(
                    catalogIds, properties: [.albums, .artists])
                fetchedResults.append(
                    contentsOf: songs.map { self.formatSong($0, playbackType: "song") })
            }

            // Restore original order
            var resultsDict: [String: [String: Any]] = [:]
            for result in fetchedResults {
                for key in ["id", "catalogId", "libraryId"] {
                    if let id = result[key] as? String {
                        resultsDict[id] = result
                    }
                }
            }

            // compactMap preserves order of `ids` and filters out any nil values automatically
            return ids.compactMap { resultsDict[$0] }
        }

        AsyncFunction("getSongFavoriteStatus") { (id: String) async throws -> [String: Any] in
            let catalogID = try await self.resolveCatalogSongID(id)
            let storefrontID = try await self.currentStorefrontID()
            let encodedID = catalogID.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed)
                ?? catalogID
            let response = try await self.makeAPIRequest(
                path: "/v1/catalog/\(storefrontID)/songs/\(encodedID)?extend=inFavorites")
            let song = (response["data"] as? [[String: Any]])?.first
            let attributes = song?["attributes"] as? [String: Any]
            return ["isFavorite": attributes?["inFavorites"] as? Bool ?? false]
        }

        AsyncFunction("setSongFavoriteStatus") {
            (id: String, isFavorite: Bool) async throws -> [String: Any] in
            let catalogID = try await self.resolveCatalogSongID(id)
            let encodedID = catalogID.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed)
                ?? catalogID
            let ratingBody = isFavorite
                ? try JSONSerialization.data(withJSONObject: [
                    "type": "rating",
                    "attributes": ["value": 1]
                ])
                : nil
            _ = try await self.makeAPIRequest(
                path: "/v1/me/ratings/songs/\(encodedID)",
                method: isFavorite ? "PUT" : "DELETE",
                body: ratingBody)
            return ["isFavorite": isFavorite]
        }

        AsyncFunction("getCollectionFavoriteStatus") {
            (kind: String, id: String) async throws -> [String: Any] in
            let catalogID = try await self.resolveCatalogID(id, resourceKind: kind)
            let storefrontID = try await self.currentStorefrontID()
            let encodedID = catalogID.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed)
                ?? catalogID
            let response = try await self.makeAPIRequest(
                path: "/v1/catalog/\(storefrontID)/\(kind)/\(encodedID)?extend=inFavorites")
            let resource = (response["data"] as? [[String: Any]])?.first
            let attributes = resource?["attributes"] as? [String: Any]
            return ["isFavorite": attributes?["inFavorites"] as? Bool ?? false]
        }

        AsyncFunction("setCollectionFavoriteStatus") {
            (kind: String, id: String, isFavorite: Bool) async throws -> [String: Any] in
            let catalogID = try await self.resolveCatalogID(id, resourceKind: kind)
            let encodedID = catalogID.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed)
                ?? catalogID
            let ratingBody = isFavorite
                ? try JSONSerialization.data(withJSONObject: [
                    "type": "rating",
                    "attributes": ["value": 1]
                ])
                : nil
            _ = try await self.makeAPIRequest(
                path: "/v1/me/ratings/\(kind)/\(encodedID)",
                method: isFavorite ? "PUT" : "DELETE",
                body: ratingBody)
            return ["isFavorite": isFavorite]
        }

        AsyncFunction("getCollectionInfo") {
            (kind: String, ids: [String]) async throws -> [[String: Any]] in
            if ids.isEmpty { return [] }

            let libraryIds = ids.filter { self.isLibraryIdentifier($0) }
            let catalogIds = ids.filter { !self.isLibraryIdentifier($0) }
            var fetchedResults: [[String: Any]] = []

            if !libraryIds.isEmpty {
                let encodedIds = libraryIds
                    .map { self.queryValue($0) }
                    .joined(separator: ",")
                let response = try await self.makeAPIRequest(
                    path: "/v1/me/library/\(kind)?ids=\(encodedIds)",
                    // none of them found, so none to show
                    allowNotFound: true)
                for item in response["data"] as? [[String: Any]] ?? [] {
                    fetchedResults.append(self.formatAPIResource(item))
                }
            }

            if !catalogIds.isEmpty {
                let storefrontID = try await self.currentStorefrontID()
                let encodedIds = catalogIds
                    .map { self.queryValue($0) }
                    .joined(separator: ",")
                let response = try await self.makeAPIRequest(
                    path: "/v1/catalog/\(storefrontID)/\(kind)?ids=\(encodedIds)",
                    // none of them found, so none to show
                    allowNotFound: true)
                for item in response["data"] as? [[String: Any]] ?? [] {
                    fetchedResults.append(self.formatAPIResource(item))
                }
            }

            var resultsDict: [String: [String: Any]] = [:]
            for result in fetchedResults {
                for key in ["id", "catalogId", "libraryId"] {
                    if let id = result[key] as? String {
                        resultsDict[id] = result
                    }
                }
            }
            return ids.compactMap { resultsDict[$0] }
        }

        AsyncFunction("getUserPlaylists") {
            (options: PageOptions) async throws -> [String: Any] in
            let response = try await self.makeAPIRequest(
                path: "/v1/me/library/playlists?\(self.pageQuery(options))")
            return self.collectionResult(response)
        }

        AsyncFunction("getLibraryAlbums") {
            (options: PageOptions) async throws -> [String: Any] in
            let response = try await self.makeAPIRequest(
                path: "/v1/me/library/albums?include=catalog&extend=inFavorites&\(self.pageQuery(options))")
            return self.collectionResult(response)
        }

        // Albums or playlists in the user's library matching a term. One
        // function for both, since only the library search type differs.
        AsyncFunction("searchLibraryCollections") {
            (term: String, kind: String, options: PageOptions) async throws -> [String: Any] in
            guard let type = self.librarySearchCollectionType(kind) else {
                throw MusicKitException(
                    name: "ERR_INVALID_KIND", reason: "Unknown collection kind: \(kind)")
            }
            let encodedTerm = self.queryValue(term)
            let include = kind == "album"
                ? "&include[library-albums]=catalog&extend[library-albums]=inFavorites"
                : ""
            let response = try await self.makeAPIRequest(
                path: "/v1/me/library/search?term=\(encodedTerm)&types=\(type)"
                    + include + "&\(self.pageQuery(options))")
            let results = response["results"] as? [String: Any] ?? [:]
            let collections = results[type] as? [String: Any] ?? [:]
            return self.collectionResult(collections)
        }

        AsyncFunction("getLibraryArtists") {
            (options: PageOptions) async throws -> [String: Any] in
            // include=catalog so a library artist arrives already carrying the
            // catalog ID the artist screen needs. Without it every row would
            // cost a second request before it could be opened.
            let response = try await self.makeAPIRequest(
                path: "/v1/me/library/artists?include=catalog&\(self.pageQuery(options))")
            return self.artistCollectionResult(response)
        }

        AsyncFunction("searchLibraryArtists") {
            (term: String, options: PageOptions) async throws -> [String: Any] in
            let encodedTerm = self.queryValue(term)
            // include[library-artists]=catalog for the same reason
            // getLibraryArtists asks for it: without the catalog relationship a
            // searched library artist arrives with no catalog ID and no
            // artwork, so its tile is inert and the artist screen is
            // unreachable from library search.
            let response = try await self.makeAPIRequest(
                path: "/v1/me/library/search?term=\(encodedTerm)&types=library-artists"
                    + "&include[library-artists]=catalog&\(self.pageQuery(options))")
            // The library search payload nests one level deeper than a plain
            // library read, the same way searchLibrarySongs has to unwrap it.
            let results = response["results"] as? [String: Any] ?? [:]
            let artists = results["library-artists"] as? [String: Any] ?? [:]
            return self.artistCollectionResult(artists)
        }

        AsyncFunction("getRecentlyAdded") {
            (options: PageOptions) async throws -> [String: Any] in
            // Apple's own recently added feed: albums, playlists, and loose
            // songs in one list, already grouped the way Music groups them.
            let response = try await self.makeAPIRequest(
                path: "/v1/me/library/recently-added?\(self.pageQuery(options))")
            return self.collectionResult(response)
        }

        AsyncFunction("getRecommendations") { () async throws -> [[String: Any]] in
            try await self.recommendationSpotlights()
        }

        AsyncFunction("getAlbumSongs") {
            (albumId: String, options: PageOptions) async throws -> [String: Any] in
            let encodedID = albumId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed)
                ?? albumId
            // Library album IDs are prefixed ("l."); a bare one came from the
            // catalog, which is what a song's albumID is, and lives elsewhere.
            if self.isLibraryIdentifier(albumId) {
                let response = try await self.makeAPIRequest(
                    path: "/v1/me/library/albums/\(encodedID)/tracks?\(self.pageQuery(options))")
                return self.collectionResult(response)
            }

            let storefront = try await self.currentStorefrontID()
            let response = try await self.makeAPIRequest(
                path:
                    "/v1/catalog/\(storefront)/albums/\(encodedID)/tracks?\(self.pageQuery(options))")
            return self.collectionResult(response)
        }

        AsyncFunction("getLibrarySongs") { (options: LibrarySongOptions) async throws -> [String: Any] in
            guard #available(iOS 16.0, *) else {
                throw MusicKitException(name: "ERR_UNSUPPORTED", reason: "Library songs require iOS 16.0+")
            }

            let (limit, offset) = options.clamped()
            var request = MusicLibraryRequest<Song>()
            request.limit = limit
            request.offset = offset

            if let sortOption = options.sort?.option {
                let ascending = options.sort?.direction != "descending"
                switch sortOption {
                case "title":
                    request.sort(by: \.title, ascending: ascending)
                case "artist":
                    request.sort(by: \.artistName, ascending: ascending)
                case "album":
                    request.sort(by: \.albumTitle, ascending: ascending)
                case "dateAdded":
                    request.sort(by: \.libraryAddedDate, ascending: ascending)
                default:
                    break
                }
            }

            let response = try await request.response()
            return await self.collectionResult(response, offset: offset)
        }

        // Apple's library search endpoint rather than MusicLibrarySearchRequest,
        // which takes a limit but no offset and so cannot page. This is the same
        // call Android makes, so both platforms return the same shape.
        AsyncFunction("searchLibrarySongs") {
            (term: String, options: PageOptions) async throws -> [String: Any] in
            let encodedTerm = self.queryValue(term)
            let response = try await self.makeAPIRequest(
                path: "/v1/me/library/search?term=\(encodedTerm)&types=library-songs&\(self.pageQuery(options))")
            let results = response["results"] as? [String: Any] ?? [:]
            let songs = results["library-songs"] as? [String: Any] ?? [:]
            return self.collectionResult(songs)
        }

        // A playlist with no tracks answers 404, not an empty page, so it is
        // read as empty rather than reported as a failure.
        AsyncFunction("getPlaylistSongs") {
            (playlistId: String, options: PageOptions) async throws -> [String: Any] in
            let encodedID = playlistId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed)
                ?? playlistId
            let response = try await self.makeAPIRequest(
                path: "/v1/me/library/playlists/\(encodedID)/tracks?\(self.pageQuery(options))&include=albums",
                allowNotFound: true)
            return self.collectionResult(response)
        }

        AsyncFunction("setPlaybackQueue") { (id: String, type: String) async throws -> Void in
            guard #available(iOS 15.0, *) else { return }

            if type == "album" {
                let request = MusicCatalogResourceRequest<Album>(
                    matching: \.id, equalTo: MusicItemID(id))
                let response = try await request.response()
                guard let album = response.items.first else {
                    throw MusicKitException(name: "ERR_NOT_FOUND", reason: "Album not found: \(id)")
                }
                ApplicationMusicPlayer.shared.queue = [album]
            } else if type == "song" {
                let request = MusicCatalogResourceRequest<Song>(
                    matching: \.id, equalTo: MusicItemID(id))
                let response = try await request.response()
                guard let song = response.items.first else {
                    throw MusicKitException(name: "ERR_NOT_FOUND", reason: "Song not found: \(id)")
                }
                ApplicationMusicPlayer.shared.queue = [song]
            } else if type == "librarySong" {
                if #available(iOS 16.0, *) {
                    var request = MusicLibraryRequest<Song>()
                    request.filter(matching: \.id, equalTo: MusicItemID(id))
                    request.limit = 1
                    let response = try await request.response()
                    guard let song = response.items.first else {
                        throw MusicKitException(name: "ERR_NOT_FOUND", reason: "Library song not found: \(id)")
                    }
                    ApplicationMusicPlayer.shared.queue = [song]
                } else {
                    throw MusicKitException(
                        name: "ERR_UNSUPPORTED",
                        reason: "iOS 16.0+ required to play library songs.")
                }
            } else if type == "playlist" {
                if id.hasPrefix("p."), #available(iOS 16.0, *) {
                    var request = MusicLibraryRequest<Playlist>()
                    request.filter(matching: \.id, equalTo: MusicItemID(id))
                    request.limit = 1
                    let response = try await request.response()
                    guard let playlist = response.items.first else {
                        throw MusicKitException(name: "ERR_NOT_FOUND", reason: "Library playlist not found: \(id)")
                    }
                    ApplicationMusicPlayer.shared.queue = [playlist]
                } else {
                    let request = MusicCatalogResourceRequest<Playlist>(
                        matching: \.id, equalTo: MusicItemID(id))
                    let response = try await request.response()
                    guard let playlist = response.items.first else {
                        throw MusicKitException(name: "ERR_NOT_FOUND", reason: "Playlist not found: \(id)")
                    }
                    ApplicationMusicPlayer.shared.queue = [playlist]
                }
            } else {
                throw MusicKitException(name: "ERR_INVALID_TYPE", reason: "Unsupported queue type: \(type)")
            }
        }

        AsyncFunction("setSongPlaybackQueue") {
            (ids: [String], types: [String], startIndex: Int) async throws -> Void in
            guard #available(iOS 16.0, *) else {
                throw MusicKitException(
                    name: "ERR_UNSUPPORTED",
                    reason: "Song queues require iOS 16.0+.")
            }
            try await self.replaceSongPlaybackQueue(
                ids: ids, types: types, startIndex: startIndex)
        }

        AsyncFunction("appendSongPlaybackQueue") {
            (ids: [String], types: [String]) async throws -> Void in
            guard #available(iOS 16.0, *) else {
                throw MusicKitException(
                    name: "ERR_UNSUPPORTED",
                    reason: "Song queues require iOS 16.0+.")
            }
            try await self.appendSongPlaybackQueue(ids: ids, types: types)
        }

        AsyncFunction("insertSongsNextInQueue") {
            (ids: [String], types: [String]) async throws -> Void in
            guard #available(iOS 16.0, *) else {
                throw MusicKitException(
                    name: "ERR_UNSUPPORTED",
                    reason: "Song queues require iOS 16.0+.")
            }
            let songs = try await self.songsForQueue(ids, types: types)
            guard !songs.isEmpty else { return }
            try await ApplicationMusicPlayer.shared.queue.insert(
                songs, position: .afterCurrentEntry)
        }

        AsyncFunction("moveQueueItem") { (fromIndex: Int, toIndex: Int) throws -> Void in
            guard #available(iOS 16.0, *) else {
                throw MusicKitException(
                    name: "ERR_UNSUPPORTED",
                    reason: "Queue editing requires iOS 16.0+.")
            }
            let player = ApplicationMusicPlayer.shared
            let count = player.queue.entries.count
            guard fromIndex >= 0, fromIndex < count, toIndex >= 0, toIndex < count,
                  fromIndex != toIndex
            else { return }

            let entry = player.queue.entries[fromIndex]
            player.queue.entries.remove(at: fromIndex)
            player.queue.entries.insert(entry, at: toIndex)
        }

        AsyncFunction("removeQueueItem") { (index: Int) throws -> Void in
            guard #available(iOS 16.0, *) else {
                throw MusicKitException(
                    name: "ERR_UNSUPPORTED",
                    reason: "Queue editing requires iOS 16.0+.")
            }
            let player = ApplicationMusicPlayer.shared
            guard index >= 0, index < player.queue.entries.count else { return }
            player.queue.entries.remove(at: index)
        }

        AsyncFunction("playQueueItem") { (index: Int) async throws -> Void in
            guard #available(iOS 16.0, *) else {
                throw MusicKitException(
                    name: "ERR_UNSUPPORTED",
                    reason: "Queue editing requires iOS 16.0+.")
            }
            let player = ApplicationMusicPlayer.shared
            guard index >= 0, index < player.queue.entries.count,
                  let current = self.currentQueueIndex(), current != index
            else { return }

            if index < current {
                // MusicKit will not move the cursor directly, so walk it back.
                try await self.skipIgnoringRepeatOne {
                    for _ in 0..<(current - index) {
                        try await player.skipToPreviousEntry()
                    }
                }
                return
            }

            // Forward is one skip once everything in between is gone, which is
            // also what Apple Music's up-next list does to the songs skipped.
            if index > current + 1 {
                player.queue.entries.removeSubrange((current + 1)..<index)
            }
            try await self.skipIgnoringRepeatOne {
                try await player.skipToNextEntry()
            }
        }

        AsyncFunction("setShuffleMode") { (mode: String) throws -> Void in
            guard #available(iOS 16.0, *) else {
                throw MusicKitException(
                    name: "ERR_UNSUPPORTED",
                    reason: "Shuffle requires iOS 16.0+.")
            }
            ApplicationMusicPlayer.shared.state.shuffleMode =
                mode == "songs" ? .songs : .off
        }

        AsyncFunction("setRepeatMode") { (mode: String) throws -> Void in
            guard #available(iOS 16.0, *) else {
                throw MusicKitException(
                    name: "ERR_UNSUPPORTED",
                    reason: "Repeat requires iOS 16.0+.")
            }
            switch mode {
            case "one": ApplicationMusicPlayer.shared.state.repeatMode = .one
            case "all": ApplicationMusicPlayer.shared.state.repeatMode = .all
            // Module-qualified: bare `.none` would resolve to Optional.none.
            default:
                ApplicationMusicPlayer.shared.state.repeatMode =
                    MusicKit.MusicPlayer.RepeatMode.none
            }
        }

        AsyncFunction("addSongsToPlaylist") {
            (playlistId: String, ids: [String]) async throws -> Void in
            let trackData = try await self.playlistTrackData(ids)
            guard !trackData.isEmpty else { return }

            let body = try JSONSerialization.data(withJSONObject: ["data": trackData])
            let encodedID =
                playlistId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed)
                ?? playlistId
            _ = try await self.makeAPIRequest(
                path: "/v1/me/library/playlists/\(encodedID)/tracks",
                method: "POST",
                body: body)
        }

        AsyncFunction("createPlaylist") {
            (name: String, ids: [String]) async throws -> [String: Any] in
            let trackData = try await self.playlistTrackData(ids)
            var payload: [String: Any] = ["attributes": ["name": name]]
            if !trackData.isEmpty {
                payload["relationships"] = ["tracks": ["data": trackData]]
            }

            let body = try JSONSerialization.data(withJSONObject: payload)
            let response = try await self.makeAPIRequest(
                path: "/v1/me/library/playlists", method: "POST", body: body)
            guard let playlist = (response["data"] as? [[String: Any]])?.first else {
                throw MusicKitException(
                    name: "ERR_APPLE_MUSIC_API",
                    reason: "Apple Music did not return the new playlist.")
            }
            return self.formatAPIResource(playlist)
        }

        AsyncFunction("getSongArtists") { (songId: String) async throws -> [String] in
            let catalogID = try await self.resolveCatalogSongID(songId)
            let storefront = try await self.currentStorefrontID()
            let encodedID =
                catalogID.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed)
                ?? catalogID
            let response = try await self.makeAPIRequest(
                path: "/v1/catalog/\(storefront)/songs/\(encodedID)?include=artists")
            let song = (response["data"] as? [[String: Any]])?.first
            let relationships = song?["relationships"] as? [String: Any]
            let artists = relationships?["artists"] as? [String: Any]
            let data = artists?["data"] as? [[String: Any]] ?? []
            return data.compactMap { $0["id"] as? String }
        }

        AsyncFunction("getArtist") { (artistId: String) async throws -> [String: Any] in
            let storefront = try await self.currentStorefrontID()
            let encodedID =
                artistId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed)
                ?? artistId
            let response = try await self.makeAPIRequest(
                path:
                    "/v1/catalog/\(storefront)/artists/\(encodedID)?views=top-songs,full-albums,similar-artists")
            guard let artist = (response["data"] as? [[String: Any]])?.first else {
                throw MusicKitException(
                    name: "ERR_NOT_FOUND",
                    reason: "No Apple Music artist with ID \(artistId).")
            }

            let attributes = artist["attributes"] as? [String: Any] ?? [:]
            let views = artist["views"] as? [String: Any] ?? [:]
            var result: [String: Any] = [
                "id": artist["id"] as? String ?? artistId,
                "name": attributes["name"] as? String ?? "Unknown Artist",
                "topSongs": self.viewResources(views["top-songs"]),
                "albums": self.viewResources(views["full-albums"]),
                "similarArtists": self.viewArtists(views["similar-artists"]),
            ]
            if let genres = attributes["genreNames"] as? [String] {
                result["genres"] = genres
            }
            if let note = self.editorialNote(attributes) {
                result["editorialNote"] = note
            }
            if let shareURL = attributes["url"] as? String, !shareURL.isEmpty {
                result["shareUrl"] = shareURL
            }
            if let artwork = attributes["artwork"] as? [String: Any] {
                if let template = artwork["url"] as? String {
                    // The artist screen runs this full bleed behind its header,
                    // so it is asked for at hero size rather than tile size.
                    // The small one is what it shows until that arrives.
                    result["artworkUrl"] = self.artworkURL(template, width: 1200, height: 1200)
                    result["artworkUrlSmall"] = self.artworkURL(template, width: 300, height: 300)
                }
                if let artworkColor = self.artworkColorHex(artwork) {
                    result["artworkColor"] = artworkColor
                }
            }
            return result
        }
    }

    /// The library search type for a collection kind, or nil for anything else.
    private func librarySearchCollectionType(_ kind: String) -> String? {
        switch kind {
        case "album": return "library-albums"
        case "playlist": return "library-playlists"
        default: return nil
        }
    }

    /// Apple prefixes every library identifier. A bare numeric ID is a catalog
    /// one, and the two live at different API paths.
    private func isLibraryIdentifier(_ id: String) -> Bool {
        id.contains(".")
    }

    /// Playlist writes address catalog songs, so a library-only ID has to be
    /// resolved first or Apple rejects the whole request.
    private func playlistTrackData(_ ids: [String]) async throws -> [[String: String]] {
        var trackData: [[String: String]] = []
        for id in ids {
            let catalogID = try await resolveCatalogSongID(id)
            trackData.append(["id": catalogID, "type": "songs"])
        }
        return trackData
    }

    private func viewResources(_ view: Any?) -> [[String: Any]] {
        let data = (view as? [String: Any])?["data"] as? [[String: Any]] ?? []
        return data.map(formatAPIResource)
    }

    /// The artist counterpart to `viewResources`, for a view like `similar-artists`.
    private func viewArtists(_ view: Any?) -> [[String: Any]] {
        let data = (view as? [String: Any])?["data"] as? [[String: Any]] ?? []
        return data.map(formatAPIArtist)
    }
}
