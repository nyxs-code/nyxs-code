#!/bin/sh
# `nyxs --host` with a display nobody sees. WebKit draws nothing on a GPU there is none of.
export WEBKIT_DISABLE_DMABUF_RENDERER=1 WEBKIT_DISABLE_COMPOSITING_MODE=1 DISPLAY=:9
pgrep Xvfb >/dev/null || {
  Xvfb :9 -screen 0 800x600x24 -nolisten tcp >/dev/null 2>&1 &
  sleep 0.5
}
exec nyxs --host
