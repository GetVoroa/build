# Voroa build workflow

[Voroa](https://getvoroa.com) can build your service on your own GitHub Actions minutes. This repository holds the
workflow that does it. Your repository keeps one short file that calls it: [`example/voroa-build.yml`](example/voroa-build.yml).

## What happens

1. You deploy in Voroa, or push to your branch. Voroa starts the workflow in your repository.
2. The workflow proves which run it is with GitHub's identity token. You store no Voroa key in your repository.
3. It checks out the one commit Voroa asked for and builds it.
4. It sends the finished image to Voroa. Voroa runs it, checks it and keeps it for rollback, as with any other build.

The deploy log in Voroa shows the whole build.

## What it can access

- Your code: read only, with the token GitHub gives to every run.
- The build variables you allowed in Voroa. Voroa hides their values in the log where it can recognise them. Values
  shorter than 6 characters, and values your build changes or encodes before printing them, are not hidden.
- After the build, a key that sends this one image. It works for one hour and only for this service.

Your build steps run inside Docker and cannot see any of these keys.

In a public repository the build output is not printed in the Actions log, because anyone could read it there.

## Files

| File | Job |
|---|---|
| `runner/main.mjs` | the order of the steps |
| `runner/voroa.mjs` | talking to Voroa |
| `runner/source.mjs` | checking out the commit |
| `runner/automatic.mjs`, `runner/dockerfile.mjs` | the two ways to build |
| `runner/site.mjs` | checks that a single-page site has something to serve |
| `runner/image.mjs` | sending the image |
| `runner/log.mjs`, `runner/errors.mjs`, `runner/process.mjs` | log, failure reasons, running commands |

`test/unit.test.mjs` runs anywhere. `test/e2e.mjs` runs whole builds on a GitHub machine.
