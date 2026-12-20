#!/usr/bin/env python3
"""Rough cut: slides + recorded scenes + short TTS voiceover -> docs/video/out/zgrant-guard.mp4 (~2 min).

Each scene video is sped up (max x3) to fit its voiceover line; slides are held for the line.
Usage: python3 docs/video/assemble.py   (needs ffmpeg + macOS `say`)
"""
import json, os, subprocess

HERE = os.path.dirname(os.path.abspath(__file__))
FOOT = os.path.join(HERE, 'footage')
OUT = os.path.join(HERE, 'out')
os.makedirs(OUT, exist_ok=True)
VOICE = 'Samantha'  # en_US; localized names like 'Eddy (English (US))' silently fall back to the system (Russian) voice

# (source, cut ranges in seconds or None = whole clip, voiceover)
ROWS = [
    ('slides/1-title.png', None, 'Who authorized paying exactly this amount, to exactly this recipient? Usually, the only answer is a chat screenshot.'),
    ('slides/2-how.png', None, 'ZGrant Guard makes a Zcash payment carry its own authorization. The committee signs, the treasurer pays a checked request, and anyone can verify.'),
    ('footage/S3_create_grant.mp4', None, 'The foundation creates a grant: three members, two must approve, and Aliya declares a conflict of interest. Each member gets a personal invite link.'),
    ('footage/S4_member_keys.mp4', [(0, 8), (18, 29)], 'Boris creates his own key in the browser. Only the public key leaves his device, so nobody can vote for him.'),
    ('footage/S5_committee_vote.mp4', None, 'Dana and Boris approve the exact amount, recipient and memo, and their pages update live. Aliya signs too: recorded, but not counted.'),
    ('footage/S7a_payment_request.mp4', None, 'The treasurer gets a checked ZIP-321 request. Its shielded memo carries the fingerprint of the approved decision.'),
    ('footage/S7b_record_txid.mp4', None, 'After sending, the treasurer records the transaction ID and closes the milestone.'),
    ('footage/S8_recipient_memo.mp4', None, 'On the grantee side, the memo matches the approved decision.'),
    ('footage/S9_export_verify.mp4', None, 'Anyone can re-check the whole grant offline. Exit zero. Edit the approved amount: exit one.'),
    ('slides/3-proof.png', None, 'We also ran this end to end on Zcash testnet, with a real shielded payment.'),
    ('slides/4-outro.png', None, 'ZGrant Guard. A Zcash payment that carries its own authorization.'),
]
# Neural voice via edge-tts if available (EDGE_TTS=/path/to/edge-tts), else macOS say.
EDGE_TTS = os.environ.get('EDGE_TTS')
EDGE_VOICE = os.environ.get('EDGE_VOICE', 'en-US-AndrewNeural')
MAX_SPEED = 2.2
ROW_MAX = {'S8_recipient_memo': 1.0, 'S9_export_verify': 1.25, 'S7a_payment_request': 1.3, 'S7b_record_txid': 1.6}
PAD = 0.6  # silence after each line


def run(*a):
    subprocess.run(a, check=True)


def duration(p):
    return float(subprocess.check_output(['ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', p]).decode())


segs = []
for i, (src, cuts, vo) in enumerate(ROWS, 1):
    aiff = os.path.join(OUT, f'vo{i:02d}.mp3')
    if EDGE_TTS:
        run(EDGE_TTS, '--voice', EDGE_VOICE, '--rate', '+4%', '--text', vo, '--write-media', aiff)
    else:
        aiff = aiff[:-4] + '.aiff'
        run('say', '-v', VOICE, '-r', '178', '-o', aiff, vo)
    d_vo = duration(aiff)
    seg = os.path.join(OUT, f'seg{i:02d}.mp4')
    path = os.path.join(HERE, src)
    if src.endswith('.png'):
        d = d_vo + PAD + 0.4
        vf = 'scale=1920:1080,format=yuv420p,fps=30'
        run('ffmpeg', '-loglevel', 'error', '-y', '-loop', '1', '-t', f'{d:.2f}', '-i', path, '-i', aiff,
            '-filter_complex', f'[0:v]{vf}[v];[1:a]apad,atrim=0:{d:.2f},aresample=48000[a]',
            '-map', '[v]', '-map', '[a]', '-c:v', 'libx264', '-crf', '20', '-c:a', 'aac', '-b:a', '160k', '-t', f'{d:.2f}', seg)
    else:
        src_d = duration(path)
        parts = cuts or [(0, src_d)]
        sel = '+'.join(f'between(t,{a},{b})' for a, b in parts)
        kept = sum(b - a for a, b in parts)
        target = d_vo + PAD
        mx = next((v for k, v in ROW_MAX.items() if k in src), MAX_SPEED)
        speed = min(mx, max(1.0, kept / target))
        d = kept / speed
        if d < target:
            d_hold = target - d
        else:
            d_hold = 0
        d_total = d + d_hold
        vf = (f"[0:v]select='{sel}',setpts=N/30/TB,setpts=PTS/{speed:.4f},fps=30,"
              f"tpad=stop_mode=clone:stop_duration={d_hold:.2f},format=yuv420p[v]")
        run('ffmpeg', '-loglevel', 'error', '-y', '-i', path, '-i', aiff,
            '-filter_complex', f"{vf};[1:a]apad,atrim=0:{d_total:.2f},aresample=48000[a]",
            '-map', '[v]', '-map', '[a]', '-c:v', 'libx264', '-crf', '20', '-c:a', 'aac', '-b:a', '160k', '-t', f'{d_total:.2f}', seg)
    os.remove(aiff)
    segs.append(seg)
    print(f'{i:02d} {src:34s} vo={d_vo:5.1f}s seg={duration(seg):5.1f}s')

lst = os.path.join(OUT, 'list.txt')
with open(lst, 'w') as f:
    f.writelines(f"file '{s}'\n" for s in segs)
final = os.path.join(OUT, 'zgrant-guard.mp4')
run('ffmpeg', '-loglevel', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', lst, '-c', 'copy', '-movflags', '+faststart', final)
for s in segs:
    os.remove(s)
os.remove(lst)
print(f'\n{final}: {duration(final):.1f}s')
