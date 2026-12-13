# Dockerfile — one small image: the PocketBase server plus this app's migrations and page.
# PocketBase has no official image, so we download the release zip and check its SHA-256
# against the value published in the release's checksums.txt.
# To upgrade: read the release notes (github.com/pocketbase/pocketbase/releases), then change
# both ARGs below and rebuild. See README.md › "Updating".
FROM alpine:3

ARG PB_VERSION=0.40.6
ARG PB_SHA256=0e1f609158ed945f809f8a02ae012aa0427129c66ebb63c1aee76f2c0309373f

# ADD --checksum makes Docker refuse the build if the download doesn't match the hash.
ADD --checksum=sha256:${PB_SHA256} \
    "https://github.com/pocketbase/pocketbase/releases/download/v${PB_VERSION}/pocketbase_${PB_VERSION}_linux_amd64.zip" /tmp/pb.zip
RUN apk add --no-cache ca-certificates \
 && unzip /tmp/pb.zip pocketbase -d /pb \
 && rm /tmp/pb.zip

COPY pb_migrations /pb/pb_migrations
COPY pb_public /pb/pb_public

# pb_data (the SQLite database + uploaded files) must be a volume, or it is lost on rebuild.
VOLUME /pb/pb_data
EXPOSE 8090
CMD ["/pb/pocketbase", "serve", "--http=0.0.0.0:8090", "--dir=/pb/pb_data", "--migrationsDir=/pb/pb_migrations", "--publicDir=/pb/pb_public"]
