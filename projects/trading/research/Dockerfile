FROM python:3.12-slim-bookworm
WORKDIR /app
ENV HOME=/data PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1
RUN mkdir /public && chown 10001:10001 /public && mkdir -p /data/.local/share/trading-research/tickets && chmod 700 /data/.local/share/trading-research/tickets && chown -R 10001:10001 /data
COPY src/ ./
USER 10001:10001
HEALTHCHECK --interval=60s --start-period=180s --timeout=10s --retries=3 CMD ["python","-m","trading_research.tickets.service","health"]
CMD ["python","-m","trading_research.tickets.service"]
