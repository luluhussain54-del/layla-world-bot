FROM node:20-bookworm-slim

# yt-dlp و gallery-dl بأحدث إصدار عند كل بناء صورة (لا تثبيت على إصدار قديم):
# إنستغرام/تيك توك يغيّران طرق الحجب باستمرار، والإصدار القديم سبب شائع
# لفشل جلب الروابط. curl-cffi يفعّل --impersonate في yt-dlp.
RUN apt-get update && apt-get install -y \
    ffmpeg \
    python3 \
    python3-pip \
    ca-certificates \
    && pip3 install --no-cache-dir --break-system-packages -U \
        "yt-dlp[default,curl-cffi]" \
        gallery-dl \
        Pillow \
    && yt-dlp --version \
    && gallery-dl --version \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package*.json ./
RUN npm install --production

COPY . .

EXPOSE 3000
CMD ["node", "server.js"]
