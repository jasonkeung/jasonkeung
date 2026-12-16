# Tiny World Studio — Short-Form Scriptwriting Guide

Every script should sound like a sharp, curious friend leaning over at lunch — **never** an LLM reciting a slide deck.

## 1. Kill the "AI Explainer" Tells
Ban these robotic habits in every draft:
- **No textbook transitions:** Cut *"Start simple"*, *"Now zoom out"*, *"Here's why"*, *"Let's break it down"*, *"The scoreboard tells the story"*, *"In conclusion"*.
- **No neat 3-item summary clichés:** Avoid *"Socks, cities, or code—X is mathematically unavoidable."* Speak like a real person instead.
- **No throat-clearing intros or outros:** Sentence 1 starts *inside* the paradox on frame 1–4. The final word either punches the joke or loops seamlessly back into Sentence 1.
- **No sterile jargon:** Swap academic phrasing (*"mean vs. median"*, *"mathematically unavoidable"*, *"cardinality"*) for plain, vivid English (*"somebody's getting a roommate"*, *"your computer has no clue which file was yours"*).

## 2. Write for the Ear, Not the Eye
- **Mix sentence lengths:** Pair one conversational run-on with a blunt 3–5 word punch (*"Pull two—maybe you get unlucky: one black, one blue. Now grab a third."*).
- **Use contractions & spoken rhythm:** *you've, doesn't, can't, it's, here's* — read every line out loud; if you stumble, cut words.
- **Create a 2-second curiosity itch before answering:** Don't blurt out the answer in the same breath as the setup. Let the viewer's brain almost finish the thought first.
- Follow one mystery from the opening image to the payoff. Save the explanation for the climax and mark that beat with `musicDrop: true` in Format 5. Scene 1 should give viewers something to wonder about.
- Cut fragment strings such as “That engine? Been humming. For three hours straight.” Read the thought in one breath and write it that way. Allow at most two ellipses per script. Turn rapid-fire rhetorical questions into observations.

### Pace by format

| Format | Narration target | Finished runtime |
| --- | --- | --- |
| 1 & 2 · Fast vertical Tiny World / CS simulations | 185–205 words at about 3.1–3.4 words/s | About 60 s |
| 4 · Fast TikTok news/demo | 100–120 words before speedup | 25–35 s |
| 5 · Measured explainer | 120–145 plain-English words plus 5.5–7.5 s of intentional pauses | A natural 45–58 s |

Let the recorded take set scene timing. Avoid stretching any scene pause beyond about 1.1 s to fill a minute.

## 3. Split the Job Between Voice and Visuals
- **Never narrate what's already drawn on screen:** If the visual clearly shows `BASE $145K`, `16 files`, or `HOLE 2`, the voice carries the **attitude, disbelief, stakes, or joke** — not a redundant audio description.
- **Anchor 2–3 deadpan human beats per minute:** Small dry reactions (*"Sounds completely made up, right?"*, *"At least he gets to keep the box"*, *"somebody's getting a roommate"*) turn dry math/econ into a personality-driven channel.

## 4. Example arc for a 60-second short
1. **Paradox Hook (0–7 s):** State an absurd-sounding true outcome as plain fact + instant disbelief check.
2. **Concrete Toy Intuition (7–22 s):** One tiny physical scenario a 10-year-old grasps in 5 seconds (2 sock colors, 1 engineer hopping across the street, 1 customer hitting `SOLD OUT!`).
3. **Escalation & Visual Gags (22–45 s):** Scale the tiny rule up to wild stakes (8 million people, 300 careers, 4-bit compression) with visible cause-and-effect and 1–2 dry comedy moments.
4. **Climax Twist + Brief Silence (45–54 s):** Drop the music for ~1–1.5 s right before the sharpest twist so the punchline hits hard.
5. **Clean Landing / Loop (54–60 s):** One crisp takeaway or seamless loop phrase (*"Which is why..."* → Frame 0).

## 5. Pre-Render Script Checkpoint
Always draft and tune the standalone script first (2–3 hook variations when exploring a new topic), generate the voiceover preview (`--mode vo`), and listen to the cadence **before** investing in full 3D/2D renders.
