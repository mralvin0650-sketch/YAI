FROM node:24-alpine

WORKDIR /app
COPY package.json server.mjs ./
COPY fixtures ./fixtures
COPY lib ./lib
COPY public ./public

ENV HOST=0.0.0.0
ENV PORT=4173
EXPOSE 4173

CMD ["node", "server.mjs"]
