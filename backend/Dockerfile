FROM python:3.12-slim

WORKDIR /app
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

RUN groupadd --gid 10001 lms \
    && useradd --uid 10001 --gid 10001 --create-home --shell /usr/sbin/nologin lms

COPY . .
RUN pip install --no-cache-dir -e ".[s3]" \
    && sed -i 's/\r$//' /app/entrypoint.sh \
    && chmod +x /app/entrypoint.sh \
    && mkdir -p /app/uploads \
    && chown -R 10001:10001 /app /app/uploads

USER 10001

EXPOSE 8000
ENTRYPOINT ["/app/entrypoint.sh"]
