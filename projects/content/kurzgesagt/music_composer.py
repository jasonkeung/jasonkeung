"""Beat-scored stereo underscore. Times in cues and drop windows are seconds."""
from dataclasses import dataclass, replace
from functools import lru_cache

import numpy as np


@dataclass(frozen=True)
class Score:
    bpm: int
    tonic: int
    bass: tuple
    chords: tuple
    # Each phrase is (onset in beats, duration in beats, chord voice).
    call: tuple
    answer: tuple
    arp: tuple
    bass_beats: tuple


SCORES = {
    "cosmic": Score(96, 38, (38, 34, 41, 36),
        ((53,57,60,62,64), (53,57,58,62), (53,57,60,64), (52,55,57,60)),
        ((0,1.35,1),(1.5,.4,2),(2,1.6,3)), ((0,.8,3),(1,.65,2),(2,1.75,0)),
        (0,1,2,1,3,2,1,2), (0,2.5)),
    "mechanical": Score(108, 40, (40,36,43,42),
        ((55,59,64,67),(55,59,60,64),(55,59,62,67),(54,57,62,66)),
        ((0,.45,0),(.75,.22,0),(1.5,.3,1),(2,.8,2)), ((0,.45,3),(.75,.4,2),(2,1.3,1)),
        (0,0,2,1,0,3,1,2), (0,.75,2,3.5)),
    "pulse": Score(114, 41, (41,37,44,39),
        ((53,56,60,63),(53,56,60,61),(51,56,60,63),(51,55,58,63)),
        ((0,.65,1),(1,.4,2),(1.5,.25,1),(2,1.2,3)), ((0,.85,3),(1.25,.4,2),(2,.65,1),(3,.7,0)),
        (0,2,1,3,2,1,3,2), (0,.5,1.5,2,2.5,3.5)),
    "playful": Score(112, 43, (43,40,36,38),
        ((54,55,59,62),(52,55,59,62),(52,55,59,60),(50,54,57,59)),
        ((0,.38,1),(.75,.35,2),(2,.42,3),(2.75,.28,2)), ((0,.35,2),(1.5,.32,3),(2,.65,1),(3.5,.28,0)),
        (1,3,2,0), (0,1.5,2.75)),
    "dramatic": Score(92, 36, (36,32,39,31),
        ((51,55,60,63),(51,55,56,60),(51,55,58,63),(50,55,60,62)),
        ((0,1.65,0),(2,1.4,1)), ((0,.85,3),(1.5,.38,2),(2,1.85,1)),
        (0,1,2,1), (0,2)),
    "crystalline": Score(104, 45, (42,38,45,40),
        ((52,54,57,61),(50,54,57,61),(52,57,61,64),(52,56,59,64)),
        ((0,.8,2),(1,.38,3),(1.5,.35,2),(2,1.35,1)), ((0,1.2,3),(1.5,.3,1),(2,1,2),(3.25,.45,0)),
        (0,2,1,3,2,3,1,2), (0,1.5,3)),
}


# Two alternate four-bar cadences per mood, in zero-based diatonic degrees.
CADENCES = {
    "cosmic": ((0, 2, 6, 3), (5, 6, 0, 4)),
    "mechanical": ((0, 2, 6, 3), (5, 3, 6, 0)),
    "pulse": ((0, 6, 5, 4), (2, 5, 6, 0)),
    "playful": ((0, 1, 4, 5), (3, 4, 0, 1)),
    "dramatic": ((0, 6, 5, 3), (5, 3, 4, 0)),
    "crystalline": ((0, 4, 5, 3), (3, 1, 4, 0)),
}


def score_for(mood, seed):
    score = SCORES[mood]
    variant = seed % 3
    if not variant:
        return score
    scale = ((0,2,4,5,7,9,11) if mood in ("playful", "crystalline")
             else (0,2,3,5,7,8,10))
    bass, chords = [], []
    previous = score.chords[0][:4]
    for degree in CADENCES[mood][variant - 1]:
        bass.append(score.tonic + scale[degree] - (12 if degree > 3 else 0))
        classes = {(score.tonic + scale[(degree + offset) % 7]) % 12 for offset in (0,2,4,6)}
        notes = [p for p in range(45, 77) if p % 12 in classes]
        inversions = [notes[i:i+4] for i in range(len(notes)-3)]
        previous = min(inversions, key=lambda chord: sum(abs(a-b) for a,b in zip(chord,previous)))
        chords.append(tuple(previous))
    contour = (2,0,3,1) if variant == 1 else (1,3,0,2)
    def vary(phrase):
        return tuple((start, length, contour[voice]) for start, length, voice in phrase)
    return replace(score, bass=tuple(bass), chords=tuple(chords),
                   call=vary(score.call), answer=vary(score.answer))


def _fft_band(x, rate, high, low=0):
    freq = np.fft.rfftfreq(len(x), 1 / rate)
    gain = 1 / np.sqrt(1 + (freq / high) ** 8)
    if low:
        gain *= 1 / np.sqrt(1 + (low / np.maximum(freq, .01)) ** 8)
    return np.fft.irfft(np.fft.rfft(x) * gain, n=len(x)).astype('f')


def _ramp(x):
    u = np.clip(x, 0, 1)
    return u * u * (3 - 2 * u)


def _place(track, x, start, pan=0):
    a, b = max(0, start), min(len(track), start + len(x))
    if b > a:
        signal = x[a-start:b-start]
        track[a:b, 0] += signal * np.sqrt((1-pan)/2)
        track[a:b, 1] += signal * np.sqrt((1+pan)/2)


@lru_cache(maxsize=160)
def _tone(rate, midi, n, kind):
    t = np.arange(n) / rate
    f = 440 * 2 ** ((midi-69)/12)
    settings = {
        'pad': ((1,.36,.25,.16,.12,.08), .23,.32,0,1950),
        'string': ((1,.48,.31,.21,.15,.1,.07), .4,.4,0,1450),
        'bass': ((1,.22,.09), .012,.075,1.5,900),
        'pluck': ((1,.5,.28,.14,.08), .005,.09,7,2100),
        'keys': ((1,.35,.08,.23), .007,.12,3,1900),
        'bell': ((1,.23,.09,.16,.05), .022,.16,1.6,1600),
        'lead': ((1,.34,.15,.06), .035,.14,1,1500),
    }
    partials, attack, release, decay, cutoff = settings[kind]
    x = np.zeros(n)
    for h, amp in enumerate(partials, 1):
        if h*f < rate*.47:
            x += amp*np.sin((2*np.pi*f*h)*t)*np.exp(-decay*(1+.18*h)*t)
    x = _fft_band(x, rate, cutoff)
    return (x*_ramp(t/attack)*_ramp((n-1-np.arange(n))/(release*rate))).astype('f')


def _space(x, rate, rng):
    # Decorrelated diffuse reflections with a 60 dB decay across 1.2 s.
    if not len(x):
        return
    size = max(2, int(rate*1.2))
    fft_n = 1 << (size*2-1).bit_length()
    block = fft_n-size+1
    mono = x.mean(axis=1)
    for ch in range(2):
        ir = np.zeros(size)
        delays = rng.uniform(.017,1.2,384)
        np.add.at(ir, np.minimum(size-1,(rate*delays).astype(int)),
                  rng.choice([-1,1],len(delays))*np.exp(-5.76*delays)*.031)
        response = np.fft.rfft(ir, fft_n)
        for a in range(0,len(x),block):
            tail = np.fft.irfft(np.fft.rfft(mono[a:a+block],fft_n)*response, fft_n)
            n = min(fft_n,len(x)-a)
            x[a:a+n,ch] += tail[:n]


def compose_music(sample_rate: int, num_samples: int, mood: str, seed: int,
                  drop_windows: list[tuple[float,float]] | None = None) -> np.ndarray:
    s = score_for(mood, seed)
    rate = sample_rate
    rng = np.random.default_rng(seed)
    beat = 60/s.bpm
    duration = num_samples/rate
    pad, groove, arp, bass, melody = [np.zeros((num_samples,2),'f') for _ in range(5)]
    if not num_samples:
        return pad
    outro = 52 if duration >= 58 else duration
    def note(track, pitch, when, length, kind, gain, pan=0):
        x = _tone(rate, pitch, max(2,round(rate*beat*length)), kind)
        _place(track, x*gain, round(when*rate), pan)

    for bar in range(int(np.ceil(duration/(4*beat)))):
        when = bar*4*beat
        chord = s.chords[bar%4]
        root = s.bass[bar%4]
        for half in range(2):
            start = when + half*2*beat
            final = start >= outro
            harmony = chord
            if final:
                harmony = (s.tonic+12,s.tonic+(16 if mood in ('playful','crystalline') else 15),s.tonic+19)
            if start >= duration or (final and start-2*beat >= outro):
                continue
            for i,p in enumerate(harmony):
                length = (duration-start)/beat if final else 2.45
                if length <= 0:
                    continue
                note(pad,p,start,length,'string' if mood=='dramatic' else 'pad',
                     .095/np.sqrt(len(harmony)), (-1)**i*.42)
            if final:
                note(bass,s.tonic-12,start,length,'bass',.15)
        for step in s.bass_beats:
            start = when+step*beat
            if start < outro:
                note(bass,root-12 if mood=='dramatic' else root,start,
                     .46 if mood in ('playful','pulse') else 1.35,'bass',.16 if start>=5 else .055)
        for j in range(8):
            start = when+j*.5*beat
            if not 5 <= start < outro:
                continue
            pan = (-1)**(j//2)*.48
            if mood not in ('playful','dramatic') or j%2:
                p = chord[s.arp[j%len(s.arp)]]
                note(arp,p+12*(mood=='crystalline'),start,.66,'pluck',.07*(1-.18*(j%2)),pan)
                if mood=='pulse' and j%4==3:
                    note(arp,chord[2]+12,start+.25*beat,.28,'pluck',.042,-pan)
            if mood=='playful' and j in (1,4,7):
                for p in chord:
                    note(groove,p,start,.48,'keys',.032,pan)
            if j in ((0,4,6) if mood=='pulse' else (0,4)):
                note(groove,root-12,start,.35,'bass',.15)
            if mood == 'mechanical' and j in (2,6):
                rim_t = np.arange(max(2,round(rate*.055)))/rate
                rim_hz = 440*2**((s.tonic+36-69)/12)
                rim = np.sin(2*np.pi*rim_hz*rim_t)*np.exp(-105*rim_t)
                _place(groove,.075*rim*_ramp(rim_t/.001),round(start*rate),-.18)
        # A A' / B B' over two passes through the progression.
        phrase = s.call if bar%8 in (0,1,3,5) else s.answer
        for onset,length,voice in phrase:
            start = when+onset*beat
            if 16 <= start < outro:
                pitch = chord[voice]
                note(melody,pitch+12,start,length,'bell' if mood in ('cosmic','crystalline') else 'lead',.115)
                if 30<=start<44 and onset==2:
                    note(melody,chord[0],start,length,'keys',.052,-.32)

    for repeat in range(1,5):
        lag = round(.75*beat*rate*repeat)
        if 0 < lag < num_samples:
            groove[lag:] += arp[:-lag, ::-1 if repeat%2 else 1]*(.34**repeat)
    mix = pad+arp+groove+melody
    _space(mix,rate,rng)
    t = np.arange(num_samples)/rate
    for start,end in drop_windows or []:
        if end>start:
            dip = _ramp((t-start+.2)/.2)*(1-_ramp((t-end)/.55))
            mix *= (1-.842*dip[:,None])
            bass *= (1-.86*dip[:,None])
    mix += bass
    mix *= (_ramp(t/.15)*_ramp((duration-t)/min(2,duration/3)))[:,None]
    return mix * min(1.7, .85 / max(1e-12, float(np.max(np.abs(mix)))))


def compose_sfx(sample_rate, num_samples, mood, seed, cues) -> np.ndarray:
    """Score cut markers (seconds) and accent markers (absolute seconds)."""
    s = SCORES[mood]
    rng = np.random.default_rng(seed)
    out = np.zeros((num_samples,2),'f')
    for index,cue in enumerate(cues):
        if cue.get('musicDrop') and 'lastWordStartSeconds' in cue:
            events = [(1,cue['lastWordStartSeconds'])]
        else:
            events = [(0,cue['seconds'])] if index else []
            events.extend(enumerate(cue.get('accents',()),1))
        for i,seconds in events:
            pitch = s.tonic+(12 if not i else 24+7*(i%2))
            kind = 'bell' if i else 'pluck'
            x = _tone(sample_rate,pitch,max(2,round(sample_rate*(.6 if i else .25))),kind)
            _place(out,x*(.19 if i else .14),round(seconds*sample_rate),rng.uniform(-.45,.45))
    _space(out,sample_rate,rng)
    if num_samples:
        out *= _ramp(np.arange(num_samples-1,-1,-1)/(sample_rate*.02))[:,None]
    return out
