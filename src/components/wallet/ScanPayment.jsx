import { useTranslation } from 'react-i18next';
import QrScanner from '../QrScanner';
import { scannedPayment } from '../../utils/scannedPayment';

export default function ScanPayment(props) {
    const es = useTranslation().i18n.language.startsWith('es');
    return <QrScanner {...props} parse={scannedPayment} title={es ? 'Escanear pago' : 'Scan payment'}
        scanningHint={es ? 'Apunta la cámara al código QR de Lightning.' : 'Point your camera at a Lightning QR code.'}
        unsupportedHint={es ? 'Este código no contiene un pago Lightning. Escanea otro código.' : 'This code has no Lightning payment details. Scan another code.'}/>;
}
