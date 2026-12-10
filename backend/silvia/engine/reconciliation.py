"""Riconciliazione tra saldi teorici (registro) e saldi effettivi dichiarati."""
from __future__ import annotations

from dataclasses import dataclass, field


@dataclass
class AccountCheck:
    account: str
    theoretical: int
    declared: int
    hints: list[str] = field(default_factory=list)

    @property
    def difference(self) -> int:
        return self.declared - self.theoretical


def reconcile(theoretical: dict[str, int], declared: dict[str, int],
              pending: list[tuple[str, str, int]], account_names: dict[str, str],
              cash_account: str | None = None) -> list[AccountCheck]:
    """Confronta e suggerisce le cause probabili delle differenze.

    pending: trasferimenti proposti e non confermati (da, a, importo).
    Nessuna differenza viene trasformata automaticamente in ricavo o spesa.
    """
    out: list[AccountCheck] = []
    for acct, decl in declared.items():
        th = theoretical.get(acct, 0)
        chk = AccountCheck(acct, th, decl)
        diff = chk.difference
        if diff != 0:
            for a, b, amt in pending:
                if a == acct and -diff == amt:
                    chk.hints.append(f"Hai forse gia' fatto il trasferimento verso {account_names.get(b, b)} "
                                     "senza confermarlo?")
                if b == acct and diff == amt:
                    chk.hints.append(f"Hai forse gia' ricevuto il trasferimento da {account_names.get(a, a)} "
                                     "senza confermarlo?")
            if diff < 0:
                if acct == cash_account:
                    chk.hints.append("Possibili spese pagate in contanti non registrate.")
                else:
                    chk.hints.append("Possibili spese personali, commissioni bancarie o addebiti non registrati.")
            else:
                chk.hints.append("Possibili incassi non registrati, interessi o rimborsi ricevuti.")
        out.append(chk)
    return out
