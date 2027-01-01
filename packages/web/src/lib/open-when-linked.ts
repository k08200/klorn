/**
 * A ref for a <details> that a link opens: `<details ref={openAtAnchor}>` with
 * `const openAtAnchor = openWhenLinked("ai-model")` outside the component, so that
 * it is attached once and does not open again what the person closed.
 */
export function openWhenLinked(anchor: string) {
  return (node: HTMLDetailsElement | null) => {
    if (!node) return;
    const open = () => {
      if (window.location.hash === `#${anchor}`) node.open = true;
    };
    open();
    window.addEventListener("hashchange", open);
    return () => window.removeEventListener("hashchange", open);
  };
}
