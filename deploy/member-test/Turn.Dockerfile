FROM ghcr.io/coturn/coturn@sha256:974824bdefa8759b7aa4508daf5066fdd9f5411e925055b6132fb2904aecca01
USER root
# The upstream executable has file capabilities for privileged ports. This copy
# runs on 3478 and high relay ports in a container with all capabilities dropped.
RUN cp /usr/bin/turnserver /usr/local/bin/bies-turnserver && chmod 0555 /usr/local/bin/bies-turnserver
USER 64641:64641
ENTRYPOINT ["/usr/local/bin/bies-turnserver"]
CMD ["-c", "/etc/bies-turn.conf"]

