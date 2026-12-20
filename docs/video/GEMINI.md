# Edit brief for the ZGrant Guard video (for the editing AI)

You assemble a **2:40–2:55** video (hard limit 3:00), 1920×1080, 30 fps, from ready-made files.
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
| `footage/W1_zingo_send.mov` | **recorded by the owner**: Zingo wallet pays the request |
| `footage/S7b_record_txid.mp4` | treasurer records the txid and closes the milestone |
| `footage/W2_zingo_receive.mov` | **recorded by the owner**: recipient wallet shows the memo |
| `footage/S8_recipient_memo.mp4` | recipient pastes the memo → "Memo matches the approved decision" |
| `footage/S9_export_verify.mp4` | export + offline terminal check: exit 0, tampered copy exit 1 |
| `footage/manifest.json` | per scene: duration and timestamps (s) + pixel boxes of every highlighted element |
| `voiceover.en.txt` / `vo/*.mp3` | voiceover text / backup TTS per scene |

## Timeline (edit decision list)

Times inside a clip are seconds from the clip start. "Speed ×N" = speed up that range (no audio in footage).

| # | Length | Source | Cut / effects | Voiceover (English) |
|---|---|---|---|---|
| 1 | 0:00–0:12 | `slides/1-title.png` | slow zoom 100→104 % | "A grant committee approves a payout. A treasurer sends it. Months later someone asks: who authorized paying exactly this amount to exactly this recipient? Usually the only answer is a chat screenshot." |
| 2 | 0:12–0:24 | `slides/2-how.png` | cut | "ZGrant Guard makes the payment carry the answer, privately, on Zcash. The committee signs, the treasurer pays a checked request, anyone can verify." |
| 3 | 0:24–0:46 | `S3_create_grant.mp4` | keep 0–4 s; **speed ×2.5** for 4–27 s (typing); keep 27–35 s | "The foundation creates a grant: three committee members, two of three must approve, and Aliya declares a conflict of interest. No keys, no accounts. Each member gets a personal invite link." |
| 4 | 0:46–1:02 | `S4_member_keys.mp4` | keep 0–8 s; **cut** 8–18 s; keep 18–28 s (keys arrive, Fix rules click at 23.4 s) ; trim after 28 s | "Boris opens his invite and creates his own key in the browser. Only the public key leaves his device, so nobody, not even the coordinator, can vote for him." |
| 5 | 1:02–1:30 | `S5_committee_vote.mp4` | keep all; optionally speed ×1.5 for 4–11 s | "Each member sees only their own job. Dana endorses the rules and approves the exact amount, recipient and memo. Boris's page updates by itself; he approves. Quorum. Aliya signs too: recorded, but not counted." |
| 6 | 1:30–1:43 | `S7a_payment_request.mp4` | keep all | "The treasurer sees who approved and who was excluded, then gets a checked ZIP-321 payment request: a QR code or one click into the wallet." |
| 7 | 1:43–1:55 | `W1_zingo_send.mov` | trim to the action; add a #F4B728 rounded box (6 px, soft glow) around the **memo field** for 2 s and around the **Send** button for 1 s before it is pressed | "The wallet fills in the amount and a shielded memo carrying the fingerprint of the approved decision. Send." |
| 8 | 1:55–2:03 | `S7b_record_txid.mp4` | speed ×1.5 if longer than 8 s | "The treasurer records the transaction ID and closes the milestone." |
| 9 | 2:03–2:20 | `W2_zingo_receive.mov` (4 s) → `S8_recipient_memo.mp4` | in W2, box (#F4B728) around the **received memo** text | "On the recipient's side, the memo matches the approved decision. That proves which decision authorized the payment; the wallet proves the funds arrived." |
| 10 | 2:20–2:38 | `S9_export_verify.mp4` | keep all (terminal lines appear by themselves; exit 0 is green, exit 1 red) | "Anyone can re-check the whole grant offline: every signature, the conflict-of-interest rule and the hash-chained journal. Exit zero. Change one character of the recipient: exit one." |
| 11 | 2:38–2:52 | `slides/3-proof.png` (6 s) → `slides/4-outro.png` (8 s) | crossfade 0.4 s | "This ran on Zcash testnet with a real shielded payment. ZGrant Guard: a Zcash payment that carries its own authorization." |

General: hard cuts between scenes of the same person, 0.3 s crossfade when the persona changes;
background music optional, ≤ −28 LUFS under the voice; voice normalized to −16 LUFS.
If the total exceeds 2:58, speed up rows 3 and 5 further — never cut the clicks listed in `manifest.json`.

## Highlight style for anything you add yourself (wallet clips only)

Rounded rectangle, 6 px stroke #F4B728, corner radius 12 px, outer glow 20 px at 50 % opacity,
appears 0.6 s before the click, disappears 0.3 s after. Keep the wallet balance out of frame (crop if needed).
