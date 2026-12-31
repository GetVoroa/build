FROM busybox:1.36
ARG E2E_VALUE
RUN echo "arg has ${#E2E_VALUE} characters" > /built.txt && if env | grep -qE "^(ACTIONS_|GITHUB_|VOROA_)"; then echo LEAKED; exit 9; fi
CMD ["cat", "/built.txt"]
