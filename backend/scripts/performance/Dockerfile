FROM node:22-alpine

WORKDIR /app

COPY package*.json ./
COPY prisma ./prisma
RUN npm ci
RUN npx prisma generate

COPY tsconfig.json ./
COPY src ./src
COPY scripts/performance ./scripts/performance
RUN npm run build

ENV NODE_ENV=production
USER node

EXPOSE 3000
