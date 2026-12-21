# Build only from the staged Linux Community tree.
FROM ubuntu:24.04
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates libstdc++6 libatomic1 zlib1g && rm -rf /var/lib/apt/lists/*
COPY . /opt/assetflow/
RUN test "$(cat /opt/assetflow/EDITION)" = Community && test ! -e /opt/assetflow/console-dist
USER 10001:10001
ENV HOME=/data XDG_DATA_HOME=/data
WORKDIR /opt/assetflow
ENTRYPOINT ["/opt/assetflow/assetflow"]
