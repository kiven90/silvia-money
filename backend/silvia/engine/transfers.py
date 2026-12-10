"""Pianificazione dei trasferimenti bancari (specifica par. 14-15).

Il piano e' sempre DERIVATO dalla posizione corrente (celle conto x salvadanaio):
un trasferimento non confermato riappare la settimana successiva per il solo
importo ancora mancante, uno confermato non viene mai riproposto.
"""
from __future__ import annotations

from dataclasses import dataclass, field

Cell = tuple[str, str]  # (account, envelope)


@dataclass(frozen=True)
class EnvelopeTarget:
    accepted: list[str]          # conti dove il salvadanaio puo' stare, in ordine di preferenza
    stay: bool = False           # True: nessuno spostamento (es. "Da distribuire")
    cash_account: str | None = None
    cash_needed: int = 0         # contanti da avere pronti (es. compensi al centro in scadenza)


@dataclass
class PlannedTransfer:
    from_account: str
    to_account: str
    amount: int
    breakdown: dict[str, int] = field(default_factory=dict)  # envelope -> importo (con segno)


def desired_cells(cells: dict[Cell, int], env: str, t: EnvelopeTarget) -> dict[str, int]:
    current = {a: v for (a, e), v in cells.items() if e == env}
    total = sum(current.values())
    if t.stay or total <= 0 or not t.accepted:
        return dict(current)
    desired: dict[str, int] = {}
    left = total
    if t.cash_account and t.cash_needed > 0:
        c = min(left, t.cash_needed)
        desired[t.cash_account] = c
        left -= c
    # mantieni dove gia' si trova, se il conto e' ammesso
    for a in t.accepted:
        if left == 0:
            break
        have = max(0, current.get(a, 0)) - desired.get(a, 0)
        if have > 0:
            keep = min(left, have)
            desired[a] = desired.get(a, 0) + keep
            left -= keep
    if left:
        primary = t.accepted[0]
        desired[primary] = desired.get(primary, 0) + left
    return desired


def plan_transfers(cells: dict[Cell, int], targets: dict[str, EnvelopeTarget],
                   account_order: list[str], min_amount: int = 0) -> list[PlannedTransfer]:
    order = {a: i for i, a in enumerate(account_order)}
    flows: dict[tuple[str, str], dict[str, int]] = {}
    envs = sorted({e for (_, e) in cells} | set(targets))
    for env in envs:
        t = targets.get(env)
        if t is None:
            continue
        current = {a: v for (a, e), v in cells.items() if e == env}
        want = desired_cells(cells, env, t)
        accts = sorted(set(current) | set(want), key=lambda a: (order.get(a, 99), a))
        surplus = [(a, current.get(a, 0) - want.get(a, 0)) for a in accts if current.get(a, 0) > want.get(a, 0)]
        deficit = [(a, want.get(a, 0) - current.get(a, 0)) for a in accts if want.get(a, 0) > current.get(a, 0)]
        si = di = 0
        surplus = [list(x) for x in surplus]
        deficit = [list(x) for x in deficit]
        while si < len(surplus) and di < len(deficit):
            amt = min(surplus[si][1], deficit[di][1])
            key = (surplus[si][0], deficit[di][0])
            flows.setdefault(key, {})
            flows[key][env] = flows[key].get(env, 0) + amt
            surplus[si][1] -= amt
            deficit[di][1] -= amt
            if surplus[si][1] == 0:
                si += 1
            if deficit[di][1] == 0:
                di += 1
    # compensa flussi opposti sulla stessa coppia di conti
    result: list[PlannedTransfer] = []
    done: set[tuple[str, str]] = set()
    for (a, b), bd in sorted(flows.items(), key=lambda kv: (order.get(kv[0][0], 99), order.get(kv[0][1], 99))):
        if (a, b) in done:
            continue
        done.add((a, b))
        rev = flows.get((b, a), {})
        done.add((b, a))
        net = dict(bd)
        for e, v in rev.items():
            net[e] = net.get(e, 0) - v
        amount = sum(net.values())
        if amount < 0:
            a, b = b, a
            net = {e: -v for e, v in net.items()}
            amount = -amount
        net = {e: v for e, v in net.items() if v}
        if amount > 0 and amount >= min_amount:
            result.append(PlannedTransfer(a, b, amount, net))
    result.sort(key=lambda t: (order.get(t.from_account, 99), order.get(t.to_account, 99)))
    return result


def apply_partial(t: PlannedTransfer, amount: int, env_order: list[str]) -> dict[str, int]:
    """Ripartisce una conferma parziale sulle voci, in ordine di priorita' dei salvadanai."""
    if amount >= t.amount:
        return dict(t.breakdown)
    pos = {e: i for i, e in enumerate(env_order)}
    left = amount
    out: dict[str, int] = {}
    neg = {e: v for e, v in t.breakdown.items() if v < 0}
    out.update(neg)
    left -= sum(neg.values())  # le compensazioni negative liberano spazio
    for e, v in sorted(((e, v) for e, v in t.breakdown.items() if v > 0), key=lambda x: pos.get(x[0], 99)):
        take = min(v, max(0, left))
        if take:
            out[e] = take
            left -= take
    return out
