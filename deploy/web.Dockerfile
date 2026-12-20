FROM node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS build
WORKDIR /app
COPY web/package.json web/package-lock.json ./
RUN npm ci
COPY web/index.html ./
COPY web/src/ ./src/
ENV VITE_API_URL="" VITE_AR_URL="/ar/"
RUN npm run build

FROM nginx:stable-alpine@sha256:83cc137be6094da4a311e2882a048eb15d463ff06250f4c05dd611d27468bdce
COPY deploy/production.conf /etc/nginx/production.conf
COPY deploy/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist/ /usr/share/nginx/html/
COPY ar/ /usr/share/nginx/html/ar/
COPY docs/demo/demo-work-instruction.pdf /usr/share/nginx/html/demo-work-instruction.pdf
