FROM apify/actor-node:20

COPY package*.json ./
RUN npm --quiet set progress=false \
    && npm install --omit=dev --omit=optional \
    && rm -rf ~/.npm

COPY .actor ./.actor
COPY dist ./dist
COPY README.md ./README.md

CMD ["node", "dist/main.js"]
