# Edit brief for the ZGrant Guard video (for the editing AI)

> **Short version (preferred, ~1:45):** a complete rough cut already exists: `out/zgrant-guard.mp4`
> (built by `python3 docs/video/assemble.py`, same scenes, shorter voiceover, scenes sped up to fit).
> Your job: polish it. Keep the order and the short voiceover lines from `assemble.py` (`ROWS`);
> replace the robot voice with a natural one if you can; add soft transitions; keep total ≤ 2:00.
> The long timeline below is the fallback if you rebuild from scratch.

You assemble a **2:35–2:50** video (hard limit 3:00), 1920×1080, 30 fps, from ready-made files.
You do **not** need access to the app: all screen footage is already recorded, with highlights burned in.

## What is already inside the footage (do not add again)

- **Yellow glowing ring** (#F4B728) around every button or field right before it is clicked or typed into.
- **White cursor arrow** that glides to the element, plus a yellow ripple on each click.
- **Persona pill** bottom-left (yellow): who is acting, e.g. "Boris · committee member · own laptop".
- **Caption box** bottom-center (dark box, yellow border): one-line explanation of the step.

Do not add your own subtitles over the bottom 120 px; they would collide with the burned-in pill and caption.
If you add subtitles for the voiceover, place them at the **top** (y < 120 px) or omit them.

## Files (folder `docs/video/`)

| File | Content |
|---|---|
| `slides/1-title.png`, `2-how.png`, `3-proof.png`, `4-outro.png` | 1920×1080 slides |
| `footage/S3_create_grant.mp4` | coordinator creates the grant, gets invite links |
| `footage/S4_member_keys.mp4` | Boris creates his key; coordinator sees keys arrive; activates voting |
| `footage/S5_committee_vote.mp4` | Boris + Dana endorse and approve; Aliya (recused) signs, not counted |
| `footage/S7a_payment_request.mp4` | treasurer sees approvals, opens the ZIP-321 request + QR |
| `footage/S7b_record_txid.mp4` | treasurer records the txid and closes the milestone |
| `footage/S8_recipient_memo.mp4` | recipient pastes the memo → "Memo matches the approved decision" |
| `footage/S9_export_verify.mp4` | export + offline terminal check: exit 0, tampered copy exit 1 |
| `footage/manifest.json` | per scene: duration and timestamps (s) + pixel boxes of every highlighted element |
| `voiceover.en.txt` / `vo/01.mp3 … 10.mp3` | voiceover text / backup TTS, numbered by timeline row |

## Timeline (edit decision list)

Times inside a clip are seconds from the clip start. "Speed ×N" = speed up that range (no audio in footage).

| # | Length | Source | Cut / effects | Voiceover (English) |
|---|---|---|---|---|
| 1 | 0:00–0:12 | `slides/1-title.png` | slow zoom 100→104 % | "A grant committee approves a payout. A treasurer sends it. Months later someone asks: who authorized paying exactly this amount to exactly this recipient? Usually the only answer is a chat screenshot." |
| 2 | 0:12–0:24 | `slides/2-how.png` | cut | "ZGrant Guard makes the payment carry the answer, privately, on Zcash. The committee signs, the treasurer pays a checked request, anyone can verify." |
| 3 | 0:24–0:46 | `S3_create_grant.mp4` | keep 0–4 s; **speed ×2.5** for 4–27 s (typing); keep 27–35 s | "The foundation creates a grant: three committee members, two of three must approve, and Aliya declares a conflict of interest. No keys, no accounts. Each member gets a personal invite link." |
| 4 | 0:46–1:02 | `S4_member_keys.mp4` | keep 0–8 s; **cut** 8–18 s; keep 18–28 s (keys arrive, Fix rules click at 23.4 s) ; trim after 28 s | "Boris opens his invite and creates his own key in the browser. Only the public key leaves his device, so nobody, not even the coordinator, can vote for him." |
| 5 | 1:02–1:30 | `S5_committee_vote.mp4` | keep all; optionally speed ×1.5 for 4–11 s | "Each member sees only their own job. Dana endorses the rules and approves the exact amount, recipient and memo. Boris's page updates by itself; he approves. Quorum. Aliya signs too: recorded, but not counted." |
| 6 | 1:30–1:48 | `S7a_payment_request.mp4` | keep all; hold the last frame (QR) 4 s | "The treasurer sees who approved and who was excluded, then gets a checked ZIP-321 payment request: a QR code or one click into the wallet, with a shielded memo carrying the fingerprint of the approved decision." |
| 7 | 1:48–1:58 | `S7b_record_txid.mp4` | speed ×1.5 if longer than 10 s | "After sending, the treasurer records the transaction ID and closes the milestone." |
| 8 | 1:58–2:10 | `S8_recipient_memo.mp4` | keep all | "The grantee pastes the memo from their wallet: it matches the approved decision. That proves which decision authorized the payment; the wallet proves the funds arrived." |
| 9 | 2:10–2:28 | `S9_export_verify.mp4` | keep all (terminal lines appear by themselves; exit 0 green, exit 1 red) | "Anyone can re-check the whole grant offline: every signature, the conflict-of-interest rule and the hash-chained journal. Exit zero. Someone edits the approved amount: exit one." |
| 10 | 2:28–2:42 | `slides/3-proof.png` (6 s) → `slides/4-outro.png` (8 s) | crossfade 0.4 s | "We also ran this end to end on Zcash testnet with a real shielded payment. ZGrant Guard: a Zcash payment that carries its own authorization." |

General: hard cuts between scenes of the same person, 0.3 s crossfade when the persona changes;
background music optional, ≤ −28 LUFS under the voice; voice normalized to −16 LUFS.
If the total exceeds 2:58, speed up rows 3 and 5 further — never cut the clicks listed in `manifest.json`.

## Highlight style if you add any highlight yourself

Rounded rectangle, 6 px stroke #F4B728, corner radius 12 px, outer glow 20 px at 50 % opacity,
appears 0.6 s before the click, disappears 0.3 s after. 

Note: this recording uses a demo txid (`demo-no-payment`, shown as "(demo)" in the app). Do not claim on screen that this particular payment was sent; the real testnet payment is shown on `slides/3-proof.png`.
