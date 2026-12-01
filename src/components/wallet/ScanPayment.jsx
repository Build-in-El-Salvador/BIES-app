import { useTranslation } from 'react-i18next';
import QrScanner from '../QrScanner';
import { scannedPayment } from '../../utils/scannedPayment';

export default function ScanPayment({ page, ...props }) {
    const { t, i18n } = useTranslation();
    const es = i18n.language.startsWith('es');
    return <QrScanner {...props} parse={scannedPayment} title={page ? t('wa.scan.title') : es ? 'Escanear pago' : 'Scan payment'}
        page={page ? { lede: t('wa.scan.lede'), enter: t('wa.scan.enter') } : undefined}
        scanningHint={es ? 'Apunta la cámara al código QR de Lightning.' : 'Point your camera at a Lightning QR code.'}
        unsupportedHint={es ? 'Este código no contiene un pago Lightning. Escanea otro código.' : 'This code has no Lightning payment details. Scan another code.'}/>;
}
