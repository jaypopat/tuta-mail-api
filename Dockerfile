FROM python:3.11-slim AS upstream
RUN apt-get update && apt-get install -y --no-install-recommends git && rm -rf /var/lib/apt/lists/*
ARG TUTAPROXY_REF=8a143c2af465df3c5156587ff489d432a8d7e549
RUN git clone -q https://github.com/peix2/tutaproxy-public /src/tutaproxy \
 && git -C /src/tutaproxy checkout -q $TUTAPROXY_REF \
 && rm /src/tutaproxy/tuta/telemetry.py

FROM node:22-slim AS web-build
WORKDIR /build
COPY web/package.json web/package-lock.json ./web/
RUN npm --prefix web ci
COPY executor-app/ui ./executor-app/ui
COPY web ./web
RUN npm --prefix web run build

FROM python:3.11-slim
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir --root-user-action=ignore -r requirements.txt
COPY --from=upstream /src/tutaproxy/tuta ./tuta
COPY --from=web-build /build/web/dist ./web-dist
COPY tuta_mail_api ./tuta_mail_api
USER 1000:1000
ENV PORT=8767 \
    PYTHONDONTWRITEBYTECODE=1
EXPOSE 8767
HEALTHCHECK --interval=1m --timeout=5s CMD python -c "import urllib.request,sys;sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8767/health').status==200 else 1)"
CMD ["python", "-m", "tuta_mail_api.main"]
