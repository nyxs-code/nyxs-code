# The computers' image with a build of Nyxs and the made-up models (live.mjs makes the context).
FROM nyxs-cloud-pc:latest
USER root
RUN apt-get update \
 && apt-get install -y --no-install-recommends libwebkit2gtk-4.1-0 libgtk-3-0 libayatana-appindicator3-1 librsvg2-2 xvfb \
 && rm -rf /var/lib/apt/lists/*
COPY --chmod=755 host.sh /usr/local/bin/host
COPY --chmod=755 nyxs /usr/local/bin/nyxs
COPY models.mjs /opt/models.mjs
USER nyxs
