# Build and run the deltat examples app (a bun-workspace member) with its custom Next.js +
# WebSocket server. The build CONTEXT is the repo ROOT, because the workspace lockfile and the
# workspace deps (@open-deltat/client, @open-deltat/shared in packages/*) live there. The compose uses
# { context: ., dockerfile: demo/Dockerfile } so these COPY paths resolve from the root.
# The exact version CI tests with (.github/workflows/ci.yml). Bun before 1.5 can abort on macOS when
# its idle WebAssembly thread ends; a floating tag would let the live site run what nothing tested.
FROM oven/bun:1.5.0

WORKDIR /app

# Copy the whole workspace so `workspace:*` deps resolve, then install.
# (.dockerignore keeps node_modules/.next/.git/data out of the build context.)
# Not --frozen-lockfile: the committed lock drifts across bun versions, and a deploy build
# should reconcile it rather than hard-fail (bun's own advice when the lock has changes).
COPY . .
RUN bun install

# @open-deltat/client and @open-deltat/mcp publish from dist/ (tsc output, gitignored), so neither is
# in the clone and `bun install` only symlinks them. Build both before the app imports them: sign-in
# and the hosted /mcp endpoint import @open-deltat/mcp. Its build script builds the client first.
# (@open-deltat/shared ships raw .ts and needs no build.)
RUN cd packages/mcp && bun run build

# Production Next build for the demo (output lands in demo/.next).
RUN cd demo && bun run build

ENV NODE_ENV=production
ENV PORT=3000
EXPOSE 3000
WORKDIR /app/demo
# server.ts serves Next in production mode (NODE_ENV=production) plus the /ws proxy to deltat.
CMD ["bun", "run", "server.ts"]
