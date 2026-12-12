FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY web/package.json web/package-lock.json ./
RUN npm ci
COPY web/ ./
ENV VITE_API_URL="" VITE_AR_URL="/ar/"
RUN npm run build

FROM nginx:alpine
COPY deploy/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist/ /usr/share/nginx/html/
COPY ar/ /usr/share/nginx/html/ar/
COPY docs/demo/demo-work-instruction.pdf /usr/share/nginx/html/demo-work-instruction.pdf
