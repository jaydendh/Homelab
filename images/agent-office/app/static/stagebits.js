// Small decisions of the 3D stage that need no document, so that Node can test them.

// Is the wheel ours (zoom the office) or the page's (scroll)? In a frame of another page the wheel
// belongs to the page around it until somebody steps in. On its own, the office takes the wheel
// unless the page can scroll (a phone's layout), and always for a pinch on a trackpad (ctrl).
export function wheelIsOurs({ framed, inside, ctrl = false, pageScrolls = false }) {
  if (framed) return inside;
  return ctrl || !pageScrolls;
}

// Does a finger or a pen move the camera? A mouse always may: dragging it can't scroll anything.
export function dragIsOurs({ framed, inside, pointerType }) {
  return !framed || inside || pointerType === 'mouse';
}

// How much of the loading is done, from what is known so far: the sizes of the files that have
// started (0 where the server didn't say), how many files there will be, and the bytes that came in.
// Files that haven't started yet count as the average of the others, so the bar doesn't jump back.
export function loadShare({ sizes, files, done }) {
  const known = sizes.filter((n) => n > 0);
  if (!known.length || files <= 0) return 0;
  const average = known.reduce((a, b) => a + b, 0) / known.length;
  const all = sizes.reduce((sum, n) => sum + (n > 0 ? n : average), 0) + Math.max(0, files - sizes.length) * average;
  return Math.max(0, Math.min(1, done / Math.max(all, done, 1)));
}
