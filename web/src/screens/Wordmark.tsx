/** The product name, kept in one place (PRD D-09). */
export const PRODUCT_NAME = 'Zeno';

/** Wordmark content (DESIGN §5.2): a small Moonrise tile with the initial, then the name. */
export function WordmarkText() {
  return (
    <>
      <span className="wordmark-glyph" aria-hidden="true">
        {PRODUCT_NAME.charAt(0)}
      </span>
      <span className="wordmark-name">{PRODUCT_NAME}</span>
    </>
  );
}
