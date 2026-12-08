let lockCount = 0;
let previousOverflow = "";

export function lockBodyScroll() {
  const { style } = document.body;
  if (lockCount === 0) {
    previousOverflow = style.overflow;
    style.overflow = "hidden";
  }
  lockCount += 1;

  return () => {
    lockCount -= 1;
    if (lockCount === 0) style.overflow = previousOverflow;
  };
}
