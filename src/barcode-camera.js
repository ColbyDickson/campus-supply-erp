import { BrowserCodeReader } from '@zxing/browser';
import { Code128Reader, NotFoundException, ChecksumException, FormatException } from '@zxing/library';

// A software decoder also works in browsers without the native BarcodeDetector
// API, including Safari. Limit decoding to our printed Code 128 item labels.
export const createCode128Decoder = () => new Code128Reader();
export function decodeCameraStream(stream, video, onCode, onError) {
  // Decode horizontal labels without extra canvas rotation on blank frames.
  const reader = new BrowserCodeReader(createCode128Decoder(), new Map(), {
    delayBetweenScanAttempts: 150, delayBetweenScanSuccess: 800,
  });
  return reader.decodeFromStream(stream, video, (result, error) => {
    if (result) onCode(result.getText());
    else if (error && !(error instanceof NotFoundException || error instanceof ChecksumException || error instanceof FormatException)) {
      console.warn('Barcode camera could not decode video.', error);
      onError(error);
    }
  });
}
