/** Thumbnail sidebar. Pages are drawn only when scrolled into view, one at a time. */
export class Thumbs {
  constructor(element, onPick) {
    this.element = element;
    this.onPick = onPick;
    this.current = [];
    this.clear();
  }

  clear() {
    this.observer?.disconnect();
    this.generation = (this.generation ?? 0) + 1;
    this.queue = Promise.resolve();
    this.items = [];
    this.element.replaceChildren();
  }

  load(pdf, ratio) {
    this.clear();
    const generation = this.generation;
    this.observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        this.observer.unobserve(entry.target);
        this.queue = this.queue.then(() => this.draw(pdf, entry.target, generation)).catch(console.warn);
      }
    }, { root: this.element, rootMargin: '200px' });

    this.items = Array.from({ length: pdf.numPages }, (_, i) => {
      const button = document.createElement('button');
      button.className = 'thumb';
      button.dataset.page = i + 1;
      button.ariaLabel = `Go to page ${i + 1}`;
      const frame = Object.assign(document.createElement('span'), { className: 'frame' });
      frame.style.aspectRatio = ratio;
      button.append(frame, String(i + 1));
      button.onclick = () => this.onPick(i + 1);
      return button;
    });
    this.element.append(...this.items);
    this.items.forEach((item) => this.observer.observe(item));
    this.mark(this.current);
  }

  async draw(pdf, button, generation) {
    if (generation !== this.generation) return;
    const page = await pdf.getPage(Number(button.dataset.page));
    const viewport = page.getViewport({ scale: 120 / page.getViewport({ scale: 1 }).width });
    const canvas = Object.assign(document.createElement('canvas'), { width: viewport.width, height: viewport.height });
    await page.render({ canvas, viewport }).promise;
    if (generation === this.generation) button.firstChild.replaceChildren(canvas);
  }

  mark(pages) {
    this.current = pages;
    this.items.forEach((item, i) => item.setAttribute('aria-current', pages.includes(i + 1)));
    this.reveal();
  }

  reveal() {
    if (!this.element.hidden) this.items[this.current[0] - 1]?.scrollIntoView({ block: 'nearest' });
  }
}
