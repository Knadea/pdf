// Word-dokumentum összeállítása bekezdésekből és képekből.
import { strToU8, zipSync } from 'fflate';

const clean = (text) => text.replace(/[^\t\n\r\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu, '')
  .replace(/[&<>"]/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[char]);
const twips = (points) => Math.round(points * 20);
const emu = (points) => Math.round(points * 12700);
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const RELS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

function runXml({ text, font, size, bold, italic, color }) {
  const name = clean(font);
  const half = Math.max(2, Math.round(size * 2));
  const look = `<w:rPr><w:rFonts w:ascii="${name}" w:hAnsi="${name}" w:eastAsia="${name}" w:cs="${name}"/>${bold ? '<w:b/>' : ''}${italic ? '<w:i/>' : ''}${
    color && color !== '#000000' ? `<w:color w:val="${color.slice(1)}"/>` : ''}<w:sz w:val="${half}"/><w:szCs w:val="${half}"/></w:rPr>`;
  return `<w:r>${look}${clean(text).split('\t').map((part) => (part ? `<w:t xml:space="preserve">${part}</w:t>` : '')).join('<w:tab/>').replaceAll('\n', '</w:t><w:br/><w:t xml:space="preserve">')}</w:r>`;
}
/** Azonos kinézetű szomszédos darabok egyben, hogy a Wordben ne széttöredezett szöveg legyen. */
function joined(runs) {
  const out = [];
  for (const run of runs) {
    const last = out.at(-1);
    if (last && ['font', 'size', 'bold', 'italic', 'color'].every((key) => last[key] === run[key])) last.text += run.text;
    else out.push({ ...run });
  }
  return out;
}

/** A kép a lap adott helyén, a szöveg mögött. */
const pictureXml = ({ x, y, w, h }, id) => `<w:r><w:drawing><wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" relativeHeight="${id}" behindDoc="1" locked="0" layoutInCell="1" allowOverlap="1">`
  + `<wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="page"><wp:posOffset>${emu(x)}</wp:posOffset></wp:positionH><wp:positionV relativeFrom="page"><wp:posOffset>${emu(y)}</wp:posOffset></wp:positionV>`
  + `<wp:extent cx="${emu(w)}" cy="${emu(h)}"/><wp:effectExtent l="0" t="0" r="0" b="0"/><wp:wrapNone/><wp:docPr id="${id}" name="Kép ${id}"/><wp:cNvGraphicFramePr/>`
  + `<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="${id}" name="Kép ${id}"/><pic:cNvPicPr/></pic:nvPicPr>`
  + `<pic:blipFill><a:blip r:embed="kep${id}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${emu(w)}" cy="${emu(h)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>`;

/** @param pages [{width, height, paragraphs, pictures: [{x, y, w, h, bytes, type}]}] méretek pontban */
export function docx(pages) {
  // Az egyforma méretű, egymást követő lapok közös szakaszba és margók közé kerülnek.
  const sections = [];
  for (const page of pages) {
    const last = sections.at(-1);
    if (last && Math.abs(last.width - page.width) < 2 && Math.abs(last.height - page.height) < 2) last.pages.push(page);
    else sections.push({ width: page.width, height: page.height, pages: [page] });
  }
  const files = {};
  const links = [];
  const body = [];
  let id = 0;
  sections.forEach(({ width, height, pages: list }, s) => {
    const all = list.flatMap(({ paragraphs }) => paragraphs);
    const indented = all.filter(({ column }) => !column);
    const limit = (value, most) => Math.max(18, Math.min(value, most));
    const left = limit(Math.min(...(indented.length ? indented.map((p) => p.left + Math.min(0, p.first) || p.right) : [57])), width * 0.3);
    const right = limit(width - Math.max(...(all.length ? all.map((p) => p.right) : [width - 57])), width * 0.3);
    const top = limit(Math.min(...(all.length ? all.map((p) => p.top) : [57])), 90);
    const layout = `<w:sectPr>${s ? '<w:type w:val="nextPage"/>' : ''}<w:pgSz w:w="${twips(width)}" w:h="${twips(height)}"${width > height ? ' w:orient="landscape"' : ''}/>`
      + `<w:pgMar w:top="${twips(top)}" w:right="${twips(right)}" w:bottom="400" w:left="${twips(left)}" w:header="300" w:footer="300" w:gutter="0"/></w:sectPr>`;
    list.forEach(({ paragraphs, pictures }, p) => {
      const frames = [];
      const drawn = pictures.map((picture) => {
        id++;
        files[`word/media/kep${id}.${picture.type}`] = [picture.bytes, { level: 0 }];
        links.push(`<Relationship Id="kep${id}" Type="${RELS}/image" Target="media/kep${id}.${picture.type}"/>`);
        return pictureXml(picture, id);
      }).join('');
      // Szabadon elhelyezett felirat: szövegkeret a lap adott pontján, bal és jobb oldalt egy kis ráhagyással.
      for (const frame of paragraphs.filter((row) => row.frame)) {
        const spare = Math.max(12, (frame.right - frame.left) * 0.08);
        const x = frame.align === 'center' ? frame.left - spare : frame.left;
        frames.push(`<w:p><w:pPr><w:framePr w:w="${twips(frame.right - x + spare)}" w:wrap="around" w:vAnchor="page" w:hAnchor="page" w:x="${Math.max(1, twips(x))}" w:y="${Math.max(1, twips(frame.top))}"/>`
          + `<w:spacing w:before="0" w:after="0" w:line="${twips(frame.pitch)}" w:lineRule="atLeast"/><w:jc w:val="${frame.align}"/></w:pPr>${joined(frame.runs).map(runXml).join('')}</w:p>`);
      }
      const placed = paragraphs.filter((row) => !row.frame);
      const rows = placed.length ? placed : [{ runs: [], tabs: [], align: 'left', pitch: 1, top, bottom: top, left, first: 0, size: 1 }];
      let y = top;
      rows.forEach((row, i) => {
        const jump = row.top < y - height * 0.1; // a következő hasáb eleje: egy sornyi hely elég
        const gap = jump ? row.size * 0.6 : Math.max(0, Math.min(row.top - y, height));
        const shift = row.align === 'center' && !row.column ? 2 * row.center - left - (width - right) : 0; // a felirat közepe a helyén maradjon
        const wide = row.single && row.align === 'left' && !row.column;
        const inner = `${i || !p ? '' : '<w:pageBreakBefore/>'}${row.tabs.length ? `<w:tabs>${row.tabs.map((at) => `<w:tab w:val="left" w:pos="${twips(at - left)}"/>`).join('')}</w:tabs>` : ''}`
          + `<w:spacing w:before="${twips(gap)}" w:after="0" w:line="${Math.max(1, twips(row.pitch))}" w:lineRule="atLeast"/>`
          + `<w:ind w:left="${twips(row.left ? row.left - left : Math.max(0, shift))}" w:right="${wide ? -240 : twips(Math.max(0, -shift))}"${row.first ? ` w:${row.first > 0 ? 'firstLine' : 'hanging'}="${twips(Math.abs(row.first))}"` : ''}/><w:jc w:val="${row.align}"/>`;
        const end = s < sections.length - 1 && p === list.length - 1 && i === rows.length - 1 ? layout : '';
        body.push(`<w:p><w:pPr>${inner}${end}</w:pPr>${i ? '' : drawn}${joined(row.runs).map(runXml).join('')}</w:p>`);
        if (!i) body.push(...frames);
        y = row.column ? row.bottom : Math.max(y, row.bottom);
      });
    });
    if (s === sections.length - 1) body.push(layout);
  });
  const xml = {
    '[Content_Types].xml': '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Default Extension="jpg" ContentType="image/jpeg"/>'
      + '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>',
    '_rels/.rels': `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${RELS}/officeDocument" Target="word/document.xml"/></Relationships>`,
    'word/_rels/document.xml.rels': `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="stilus" Type="${RELS}/styles" Target="styles.xml"/>${links.join('')}</Relationships>`,
    'word/styles.xml': `<w:styles ${W}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="Arial"/><w:sz w:val="22"/><w:lang w:val="hu-HU"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style></w:styles>`,
    'word/document.xml': `<w:document ${W} xmlns:r="${RELS}" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><w:body>${body.join('')}</w:body></w:document>`,
  };
  return zipSync({ ...Object.fromEntries(Object.entries(xml).map(([name, text]) => [name, strToU8(HEAD + text)])), ...files });
}
