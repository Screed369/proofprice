import { Fragment } from "react";
import { Breadcrumbs } from "../../_components/Breadcrumbs";
import { SPEC, SPEC_DOC, SPEC_PATH, SPEC_VERSION } from "../../../lib/proofs/spec";
import type { Block } from "../../../lib/proofs/spec";
import { pageMetadata } from "../../../lib/site/meta";

export const dynamic = "force-static";

export const metadata = pageMetadata({
  title: "Open Price Proof Spec",
  description: `The open specification of ProofPrice's Signed Price Proofs (${SPEC_VERSION}): the compact JWS format, header, claims, answer hash, keys, expiry and how to check a proof offline, and what a proof does and does not prove.`,
  path: SPEC_PATH,
});

/** `code` spans in a text, as <code> elements. */
function Inline({ text }: { text: string }) {
  return (
    <>
      {text.split("`").map((part, i) => (i % 2 ? <code key={i}>{part}</code> : <Fragment key={i}>{part}</Fragment>))}
    </>
  );
}

function Render({ b }: { b: Block }) {
  if (b.t === "h2") return <h2>{b.text}</h2>;
  if (b.t === "p") return <p><Inline text={b.text} /></p>;
  if (b.t === "ul")
    return (
      <ul>
        {b.items.map((i) => (
          <li key={i}><Inline text={i} /></li>
        ))}
      </ul>
    );
  if (b.t === "code")
    return (
      <pre>
        <code>{b.text}</code>
      </pre>
    );
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>{b.head.map((h) => <th key={h}>{h}</th>)}</tr>
        </thead>
        <tbody>
          {b.rows.map((r) => (
            <tr key={r[0]}>
              {r.map((c, i) => <td key={i}><Inline text={c} /></td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function ProofSpec() {
  return (
    <main>
      <Breadcrumbs items={[{ name: "Home", path: "/" }, { name: "Price proofs", path: "/proofs" }, { name: "Spec" }]} />
      <h1>Open Price Proof Spec</h1>
      <p className="lede">
        {SPEC_VERSION}. Exactly how a ProofPrice proof is built and how to check one yourself, written from the code that signs it. For a gentler
        introduction see <a href="/proofs">Signed Price Proofs</a>. The same text is in the repository as <code>{SPEC_DOC}</code>.
      </p>
      {SPEC.map((b, i) => (
        <Render key={i} b={b} />
      ))}
      <p>
        See also: <a href="/proofs">Signed Price Proofs</a> · <a href="/trust">Trust</a> · <a href="/method">Method</a>
      </p>
    </main>
  );
}
