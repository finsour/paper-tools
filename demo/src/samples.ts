// The examples, drawn in code. Every name and number in them is made up.
import { onePagePdf } from './pdf-writer';
import { toBlob } from './ui';

function newCanvas(width: number, height: number) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return { canvas, context: canvas.getContext('2d')! };
}

/** An invoice-like page, 1240 units wide. */
function invoice(context: CanvasRenderingContext2D) {
  context.fillStyle = '#1c1c22';
  context.font = 'bold 58px sans-serif';
  context.fillText('Example Stationery Shop', 100, 170);
  context.font = '30px sans-serif';
  context.fillText('12 Sample Street, Exampletown', 100, 225);
  context.fillStyle = '#1f4fa0';
  context.font = 'bold 44px sans-serif';
  context.fillText('INVOICE 0042', 100, 350);
  context.fillStyle = '#1c1c22';
  context.font = '30px sans-serif';
  context.fillText('For: Sample Customer', 100, 410);
  const rows = [
    ['Item', 'Quantity', 'Amount'],
    ['Ruled notebook', '12', '360.00'],
    ['Blue ink pen', '24', '240.00'],
    ['Paper, 500 sheets', '5', '1,450.00'],
    ['File folder', '30', '450.00'],
    ['Stapler', '2', '180.00'],
    ['Total', '', '2,680.00'],
  ];
  rows.forEach((row, i) => {
    const y = 540 + i * 80;
    context.font = i === 0 || i === rows.length - 1 ? 'bold 30px sans-serif' : '30px sans-serif';
    [100, 700, 950].forEach((x, column) => context.fillText(row[column], x, y));
    context.fillRect(100, y + 24, 1040, 2);
  });
  context.font = '28px sans-serif';
  [
    'Please pay within 30 days of the date of this invoice.',
    'Goods that are not used may be returned within one week.',
    'This page is an example and describes no real sale.',
  ].forEach((line, i) => context.fillText(line, 100, 1240 + i * 50));
  context.strokeStyle = '#b3261e';
  context.lineWidth = 6;
  context.strokeRect(780, 1440, 300, 120);
  context.fillStyle = '#b3261e';
  context.font = 'bold 48px sans-serif';
  context.fillText('SAMPLE', 830, 1518);
}

async function asFile(canvas: HTMLCanvasElement, name: string): Promise<File> {
  return new File([await toBlob(canvas)], name, { type: 'image/png' });
}

/** A photo of the page: a little slanted, with a shadow across it. */
export function samplePhoto(): Promise<File> {
  const { canvas, context } = newCanvas(1240, 1754);
  context.fillStyle = '#efece4';
  context.fillRect(0, 0, 1240, 1754);
  context.save();
  context.translate(620, 877);
  context.rotate((2 * Math.PI) / 180);
  context.translate(-620, -877);
  invoice(context);
  context.restore();
  const shadow = context.createLinearGradient(0, 1754, 1240, 0);
  shadow.addColorStop(0, 'rgba(30, 25, 50, 0.55)');
  shadow.addColorStop(0.45, 'rgba(30, 25, 50, 0.3)');
  shadow.addColorStop(0.75, 'rgba(30, 25, 50, 0)');
  context.fillStyle = shadow;
  context.fillRect(0, 0, 1240, 1754);
  return asFile(canvas, 'example-page.png');
}

export function sampleSignature(): Promise<File> {
  const { canvas, context } = newCanvas(900, 450);
  const paper = context.createLinearGradient(0, 0, 900, 450);
  paper.addColorStop(0, '#f4f2ec');
  paper.addColorStop(1, '#c9c6bf');
  context.fillStyle = paper;
  context.fillRect(0, 0, 900, 450);
  context.strokeStyle = '#1b2a6b';
  context.lineWidth = 7;
  context.lineCap = 'round';
  context.lineJoin = 'round';
  context.beginPath();
  context.moveTo(150, 290);
  context.bezierCurveTo(190, 90, 300, 80, 250, 230);
  context.bezierCurveTo(220, 320, 180, 330, 230, 260);
  context.bezierCurveTo(300, 170, 330, 200, 320, 260);
  context.bezierCurveTo(340, 310, 390, 200, 420, 230);
  context.bezierCurveTo(430, 290, 470, 260, 490, 220);
  context.bezierCurveTo(500, 300, 540, 270, 570, 230);
  context.bezierCurveTo(640, 130, 660, 120, 620, 250);
  context.bezierCurveTo(610, 310, 680, 240, 750, 210);
  context.moveTo(190, 340);
  context.bezierCurveTo(350, 310, 560, 330, 730, 290);
  context.stroke();
  return asFile(canvas, 'example-signature.png');
}

/** The page at 300 pixels per inch on A4, so that there is something to make smaller. */
export async function samplePdf(): Promise<File> {
  const { canvas, context } = newCanvas(2480, 3508);
  context.fillStyle = '#fff';
  context.fillRect(0, 0, 2480, 3508);
  context.scale(2, 2);
  invoice(context);
  const jpeg = new Uint8Array(await (await toBlob(canvas, 'image/jpeg', 0.92)).arrayBuffer());
  const pdf = onePagePdf({
    data: jpeg,
    width: canvas.width,
    height: canvas.height,
    colorSpace: 'DeviceRGB',
    bitsPerComponent: 8,
    filter: 'DCTDecode',
  });
  return new File([pdf as BlobPart], 'example.pdf', { type: 'application/pdf' });
}
