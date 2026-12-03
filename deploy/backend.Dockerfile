ARG UV_IMAGE
ARG RUST_IMAGE=rust:1.98.1-bookworm
ARG PYTHON_IMAGE=python:3.13-slim-bookworm
ARG GRAFANA_IMAGE
FROM ${UV_IMAGE} AS uv_binary
FROM ${GRAFANA_IMAGE} AS grafana
FROM ${PYTHON_IMAGE} AS waterfall
COPY --from=grafana /usr/share/grafana/public/build/3489.a72f9f55b6d33ca64317.js /tmp/upstream.js
COPY deploy/monitoring/color-waterfall.py /tmp/color-waterfall.py
RUN python /tmp/color-waterfall.py /tmp/upstream.js /tmp/waterfall.js
FROM ${RUST_IMAGE} AS build
RUN apt-get update && apt-get install -y --no-install-recommends pkg-config libssl-dev \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app/backend-api
COPY backend-api/Cargo.toml backend-api/Cargo.lock ./
COPY backend-api/src ./src
ARG SOURCE_COMMIT=development
ENV CADENZA_SOURCE_COMMIT=${SOURCE_COMMIT}
RUN cargo build --release --locked

FROM ${PYTHON_IMAGE}
COPY --from=uv_binary /uv /usr/local/bin/uv
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates libssl3 libgomp1 \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app/backend-api/ml-service
COPY backend-api/ml-service/pyproject.toml backend-api/ml-service/uv.lock ./
ENV UV_NO_CACHE=1
RUN uv sync --locked --no-dev --no-install-project --python /usr/local/bin/python
COPY backend-api/ml-service/main.py backend-api/ml-service/model_queue.py backend-api/ml-service/telemetry.py ./
COPY --from=build /app/backend-api/target/release/cadenza-backend-api /usr/local/bin/cadenza-api
COPY deploy/monitoring/ /opt/cadenza-monitoring/
COPY --from=waterfall /tmp/waterfall.js /opt/cadenza-monitoring/assets/3489.a72f9f55b6d33ca64317.js
RUN mkdir -p /cache/huggingface && chown -R 10001:10001 /cache/huggingface
ENV PATH="/app/backend-api/ml-service/.venv/bin:$PATH" PYTHONUNBUFFERED=1 HF_HOME=/cache/huggingface
WORKDIR /app/backend-api
USER 10001:10001
CMD ["cadenza-api"]
