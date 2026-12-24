FROM node:24-alpine
WORKDIR /srv
ENV NODE_ENV=production HOST=0.0.0.0 PORT=4180 DATA_FILE=/data/planner.db
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY app app
COPY server server
USER node
EXPOSE 4180
HEALTHCHECK --interval=60s --timeout=5s --start-period=10s CMD wget -qO /dev/null http://127.0.0.1:4180/api/me || exit 1
CMD ["node", "server/index.js"]
