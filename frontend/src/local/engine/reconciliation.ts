/** Riconciliazione saldi teorici/dichiarati (port di engine/reconciliation.py). */
export type AccountCheck = { account: string; theoretical: number; declared: number; hints: string[]; difference: number };

export function reconcile(theoretical: Record<string, number>, declared: [string, number][],
  pending: [string, string, number][], names: Record<string, string>, cashAccount: string | null = null): AccountCheck[] {
  const out: AccountCheck[] = [];
  for (const [acct, decl] of declared) {
    const th = theoretical[acct] ?? 0;
    const chk: AccountCheck = { account: acct, theoretical: th, declared: decl, hints: [], difference: decl - th };
    const diff = chk.difference;
    if (diff !== 0) {
      for (const [a, b, amt] of pending) {
        if (a === acct && -diff === amt) chk.hints.push(`Hai forse già fatto il trasferimento verso ${names[b] ?? b} senza confermarlo?`);
        if (b === acct && diff === amt) chk.hints.push(`Hai forse già ricevuto il trasferimento da ${names[a] ?? a} senza confermarlo?`);
      }
      if (diff < 0) chk.hints.push(acct === cashAccount ? "Possibili spese pagate in contanti non registrate."
        : "Possibili spese personali, commissioni bancarie o addebiti non registrati.");
      else chk.hints.push("Possibili incassi non registrati, interessi o rimborsi ricevuti.");
    }
    out.push(chk);
  }
  return out;
}
