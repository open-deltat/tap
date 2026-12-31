# Build and run the deltat examples app (a bun-workspace member) with its custom Next.js +
# WebSocket server. The build CONTEXT is the repo ROOT, because the workspace lockfile and the
# workspace deps (@open-deltat/client, @open-deltat/shared in packages/*) live there. The compose uses
# { context: ., dockerfile: demo/Dockerfile } so these COPY paths resolve from the root.
# Pinned: a floating tag would let a deploy run a Bun version nobody has tested the site on. Not
# older than 1.5: 1.3.8 aborted on macOS when its idle WebAssembly thread ended.
FROM oven/bun:1.5.0

WORKDIR /app

# The libraries go in before the code, so that an update of the code alone shares them with the image
# before it. They are a gigabyte, and the server keeps the images of a whole day. Every workspace
# member's package.json has to be here, or its libraries are missing and the build below fails.
COPY package.json bun.lock ./
COPY calendar/package.json calendar/
COPY demo/package.json demo/
COPY packages/cli/package.json packages/cli/
COPY packages/client/package.json packages/client/
COPY packages/examples/package.json packages/examples/
COPY packages/mcp/package.json packages/mcp/
COPY packages/shared/package.json packages/shared/
# Not --frozen-lockfile: the committed lock drifts across bun versions, and a deploy build
# should reconcile it rather than hard-fail (bun's own advice when the lock has changes).
RUN bun install

# (.dockerignore keeps node_modules/.next/.git/data out of the build context.)
COPY . .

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
