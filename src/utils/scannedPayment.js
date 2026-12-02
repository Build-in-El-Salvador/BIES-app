import { bech32 } from '@scure/base';
import { decodeLnurl, isBolt11, isLnurl } from '../services/lightningService.js';

// Only accept destinations supported by Send. A BIP-21 QR can carry an optional Lightning invoice.
export function scannedPayment(value) {
    if (typeof value !== 'string' || value.length > 8000) return null;
    let destination = value.trim();
    if (/^bitcoin:/i.test(destination)) {
        try {
            const values = new URL(destination).searchParams.getAll('lightning');
            if (values.length !== 1) return null;
            destination = values[0];
        } catch { return null; }
    }
    destination = destination.replace(/^lightning:/i, '');
    if (isBolt11(destination)) {
        try {
            const { words } = bech32.decode(destination, 8000);
            return words.length >= 111 ? destination : null;
        } catch { return null; }
    }
    if (isLnurl(destination)) {
        try {
            const url = new URL(decodeLnurl(destination));
            return url.protocol === 'https:' && !url.username && !url.password ? destination : null;
        } catch { return null; }
    }
    if (/^[a-z0-9._+-]+@(?:[a-z0-9-]+\.)+[a-z]{2,}$/i.test(destination)) return destination;
    return null;
}
