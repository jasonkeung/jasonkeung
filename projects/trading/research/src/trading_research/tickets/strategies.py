"""Ticket paper entries. Preserve every published signal and ID for historical restoration.

Append a pure predicate under a new ID, then include that ID in ACTIVE to start
forward testing. Remove from ACTIVE to wind down. No I/O, mutable state or clocks.
Inputs are immutable books, the previous fresh book or None, the built-in pressure
flag, point-in-time news confirmation, and time remaining as a timedelta.
"""


def pressure(book, previous, rising, confirmed, remaining):
    return rising


def confirmed_pressure(book, previous, rising, confirmed, remaining):
    return rising and confirmed


SIGNALS = {"pressure": pressure, "confirmed": confirmed_pressure}
ACTIVE = ("pressure", "confirmed")
