import { useMemo } from 'react';
import qrcode from 'qrcode-generator';

interface QrCodeProps {
  value: string;
  label?: string;
}

export function QrCode({ value, label = 'ZIP-321 payment request QR code' }: QrCodeProps) {
  const svgMarkup = useMemo(() => {
    const qr = qrcode(0, 'M');
    qr.addData(value);
    qr.make();
    return qr.createSvgTag({ scalable: true, margin: 4 });
  }, [value]);

  return (
    <div
      className="qr-box"
      role="img"
      aria-label={label}
      dangerouslySetInnerHTML={{ __html: svgMarkup }}
    />
  );
}
