// Pure geometry for converting a user-drawn viewport rectangle into native video pixels.
(function (root) {
  function positionFraction(token, axis) {
    const value = String(token || '50%').toLowerCase();
    if (value === 'center') return 0.5;
    if (value === 'left' || value === 'top') return 0;
    if (value === 'right' || value === 'bottom') return 1;
    if (value.endsWith('%')) {
      const n = Number.parseFloat(value);
      return Number.isFinite(n) ? Math.max(0, Math.min(1, n / 100)) : 0.5;
    }
    // CSS lengths are uncommon for video object-position. Treat an unparsed length as centered;
    // this is safer than incorrectly shifting the crop by an unknown unit.
    return 0.5;
  }

  function parseObjectPosition(value) {
    const parts = String(value || '50% 50%').trim().split(/\s+/);
    return {
      x: positionFraction(parts[0], 'x'),
      y: positionFraction(parts[1] || '50%', 'y')
    };
  }

  function createVideoMap(input) {
    const { left, top, width, height, videoWidth, videoHeight } = input;
    if (![left, top, width, height, videoWidth, videoHeight].every(Number.isFinite) || width <= 0 || height <= 0 || videoWidth <= 0 || videoHeight <= 0) {
      throw new Error('Invalid video geometry');
    }
    const right = left + width, bottom = top + height;
    const fit = input.objectFit || 'contain';
    const position = parseObjectPosition(input.objectPosition);
    let displayWidth = width, displayHeight = height;
    if (fit === 'contain' || fit === 'scale-down' || fit === 'cover' || fit === 'none') {
      let scale;
      if (fit === 'cover') scale = Math.max(width / videoWidth, height / videoHeight);
      else if (fit === 'none') scale = 1;
      else {
        scale = Math.min(width / videoWidth, height / videoHeight);
        if (fit === 'scale-down') scale = Math.min(1, scale);
      }
      displayWidth = videoWidth * scale;
      displayHeight = videoHeight * scale;
    }
    const displayLeft = left + (width - displayWidth) * position.x;
    const displayTop = top + (height - displayHeight) * position.y;
    const display = {
      left: displayLeft, top: displayTop,
      right: displayLeft + displayWidth, bottom: displayTop + displayHeight,
      width: displayWidth, height: displayHeight
    };
    const visible = {
      left: Math.max(left, display.left),
      top: Math.max(top, display.top),
      right: Math.min(right, display.right),
      bottom: Math.min(bottom, display.bottom)
    };
    visible.width = Math.max(0, visible.right - visible.left);
    visible.height = Math.max(0, visible.bottom - visible.top);
    return { viewport: { left, top, right, bottom, width, height }, display, visible, videoWidth, videoHeight, objectFit: fit };
  }

  function clampClientRect(rect, map) {
    const left = Math.max(map.visible.left, Math.min(map.visible.right, Math.min(rect.left, rect.right)));
    const right = Math.max(map.visible.left, Math.min(map.visible.right, Math.max(rect.left, rect.right)));
    const top = Math.max(map.visible.top, Math.min(map.visible.bottom, Math.min(rect.top, rect.bottom)));
    const bottom = Math.max(map.visible.top, Math.min(map.visible.bottom, Math.max(rect.top, rect.bottom)));
    return { left, top, right, bottom, width: Math.max(0, right - left), height: Math.max(0, bottom - top) };
  }

  function clientRectToSource(rect, map) {
    const clipped = clampClientRect(rect, map);
    const x0 = Math.max(0, Math.min(map.videoWidth, Math.floor((clipped.left - map.display.left) * map.videoWidth / map.display.width)));
    const y0 = Math.max(0, Math.min(map.videoHeight, Math.floor((clipped.top - map.display.top) * map.videoHeight / map.display.height)));
    const x1 = Math.max(0, Math.min(map.videoWidth, Math.ceil((clipped.right - map.display.left) * map.videoWidth / map.display.width)));
    const y1 = Math.max(0, Math.min(map.videoHeight, Math.ceil((clipped.bottom - map.display.top) * map.videoHeight / map.display.height)));
    if (x1 - x0 < 2 || y1 - y0 < 2) throw new Error('Select a larger area inside the visible video');
    return { x: x0, y: y0, width: x1 - x0, height: y1 - y0, screenRect: clipped };
  }

  const api = { createVideoMap, clampClientRect, clientRectToSource, parseObjectPosition };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.VidCopyRegionGeometry = api;
})(typeof globalThis !== 'undefined' ? globalThis : self);
