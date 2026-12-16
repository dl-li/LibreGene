export const BASES = ['T', 'C', 'A', 'G'];

export const AMINO_ACIDS = {
  A: { short: 'Ala', name: 'Alanine' },
  R: { short: 'Arg', name: 'Arginine' },
  N: { short: 'Asn', name: 'Asparagine' },
  D: { short: 'Asp', name: 'Aspartic acid' },
  C: { short: 'Cys', name: 'Cysteine' },
  Q: { short: 'Gln', name: 'Glutamine' },
  E: { short: 'Glu', name: 'Glutamic acid' },
  G: { short: 'Gly', name: 'Glycine' },
  H: { short: 'His', name: 'Histidine' },
  I: { short: 'Ile', name: 'Isoleucine' },
  L: { short: 'Leu', name: 'Leucine' },
  K: { short: 'Lys', name: 'Lysine' },
  M: { short: 'Met', name: 'Methionine' },
  F: { short: 'Phe', name: 'Phenylalanine' },
  P: { short: 'Pro', name: 'Proline' },
  S: { short: 'Ser', name: 'Serine' },
  T: { short: 'Thr', name: 'Threonine' },
  W: { short: 'Trp', name: 'Tryptophan' },
  Y: { short: 'Tyr', name: 'Tyrosine' },
  V: { short: 'Val', name: 'Valine' },
  '*': { short: 'Stop', name: 'Stop codon' },
};

export const GENETIC_CODE = {
  TTT: 'F',
  TTC: 'F',
  TTA: 'L',
  TTG: 'L',
  TCT: 'S',
  TCC: 'S',
  TCA: 'S',
  TCG: 'S',
  TAT: 'Y',
  TAC: 'Y',
  TAA: '*',
  TAG: '*',
  TGT: 'C',
  TGC: 'C',
  TGA: '*',
  TGG: 'W',
  CTT: 'L',
  CTC: 'L',
  CTA: 'L',
  CTG: 'L',
  CCT: 'P',
  CCC: 'P',
  CCA: 'P',
  CCG: 'P',
  CAT: 'H',
  CAC: 'H',
  CAA: 'Q',
  CAG: 'Q',
  CGT: 'R',
  CGC: 'R',
  CGA: 'R',
  CGG: 'R',
  ATT: 'I',
  ATC: 'I',
  ATA: 'I',
  ATG: 'M',
  ACT: 'T',
  ACC: 'T',
  ACA: 'T',
  ACG: 'T',
  AAT: 'N',
  AAC: 'N',
  AAA: 'K',
  AAG: 'K',
  AGT: 'S',
  AGC: 'S',
  AGA: 'R',
  AGG: 'R',
  GTT: 'V',
  GTC: 'V',
  GTA: 'V',
  GTG: 'V',
  GCT: 'A',
  GCC: 'A',
  GCA: 'A',
  GCG: 'A',
  GAT: 'D',
  GAC: 'D',
  GAA: 'E',
  GAG: 'E',
  GGT: 'G',
  GGC: 'G',
  GGA: 'G',
  GGG: 'G',
};

export const CODONS = Object.keys(GENETIC_CODE);

const FREQUENCIES = {
  b_subtilis:
    'AAA:0.70 AAC:0.44 AAG:0.30 AAT:0.56 ACA:0.40 ACC:0.17 ACG:0.27 ACT:0.16 AGA:0.25 AGC:0.23 AGG:0.10 AGT:0.11 ATA:0.13 ATC:0.37 ATG:1.00 ATT:0.49 CAA:0.52 CAC:0.32 CAG:0.48 CAT:0.68 CCA:0.19 CCC:0.09 CCG:0.44 CCT:0.28 CGA:0.10 CGC:0.20 CGG:0.17 CGT:0.18 CTA:0.05 CTC:0.11 CTG:0.24 CTT:0.23 GAA:0.68 GAC:0.36 GAG:0.32 GAT:0.64 GCA:0.28 GCC:0.22 GCG:0.26 GCT:0.24 GGA:0.31 GGC:0.34 GGG:0.16 GGT:0.19 GTA:0.20 GTC:0.26 GTG:0.26 GTT:0.28 TAA:0.61 TAC:0.35 TAG:0.15 TAT:0.65 TCA:0.23 TCC:0.13 TCG:0.10 TCT:0.20 TGA:0.24 TGC:0.54 TGG:1.00 TGT:0.46 TTA:0.21 TTC:0.32 TTG:0.16 TTT:0.68',
  c_elegans:
    'AAA:0.59 AAC:0.38 AAG:0.41 AAT:0.62 ACA:0.34 ACC:0.18 ACG:0.15 ACT:0.32 AGA:0.29 AGC:0.10 AGG:0.08 AGT:0.15 ATA:0.16 ATC:0.31 ATG:1.00 ATT:0.53 CAA:0.66 CAC:0.39 CAG:0.34 CAT:0.61 CCA:0.53 CCC:0.09 CCG:0.20 CCT:0.18 CGA:0.23 CGC:0.10 CGG:0.09 CGT:0.21 CTA:0.09 CTC:0.17 CTG:0.14 CTT:0.25 GAA:0.62 GAC:0.32 GAG:0.38 GAT:0.68 GCA:0.31 GCC:0.20 GCG:0.13 GCT:0.36 GGA:0.59 GGC:0.12 GGG:0.08 GGT:0.20 GTA:0.16 GTC:0.22 GTG:0.23 GTT:0.39 TAA:0.43 TAC:0.44 TAG:0.18 TAT:0.56 TCA:0.26 TCC:0.13 TCG:0.15 TCT:0.21 TGA:0.39 TGC:0.45 TGG:1.00 TGT:0.55 TTA:0.11 TTC:0.51 TTG:0.23 TTT:0.49',
  d_melanogaster:
    'AAA:0.30 AAC:0.56 AAG:0.70 AAT:0.44 ACA:0.20 ACC:0.38 ACG:0.26 ACT:0.17 AGA:0.09 AGC:0.25 AGG:0.11 AGT:0.14 ATA:0.19 ATC:0.47 ATG:1.00 ATT:0.34 CAA:0.30 CAC:0.60 CAG:0.70 CAT:0.40 CCA:0.25 CCC:0.33 CCG:0.29 CCT:0.13 CGA:0.15 CGC:0.33 CGG:0.15 CGT:0.16 CTA:0.09 CTC:0.15 CTG:0.43 CTT:0.10 GAA:0.33 GAC:0.47 GAG:0.67 GAT:0.53 GCA:0.17 GCC:0.45 GCG:0.19 GCT:0.19 GGA:0.29 GGC:0.43 GGG:0.07 GGT:0.21 GTA:0.11 GTC:0.24 GTG:0.47 GTT:0.19 TAA:0.41 TAC:0.63 TAG:0.33 TAT:0.37 TCA:0.09 TCC:0.24 TCG:0.20 TCT:0.08 TGA:0.25 TGC:0.71 TGG:1.00 TGT:0.29 TTA:0.05 TTC:0.62 TTG:0.18 TTT:0.38',
  e_coli:
    'AAA:0.76 AAC:0.55 AAG:0.24 AAT:0.45 ACA:0.13 ACC:0.44 ACG:0.27 ACT:0.16 AGA:0.04 AGC:0.28 AGG:0.02 AGT:0.15 ATA:0.07 ATC:0.42 ATG:1.00 ATT:0.51 CAA:0.35 CAC:0.43 CAG:0.65 CAT:0.57 CCA:0.19 CCC:0.12 CCG:0.53 CCT:0.16 CGA:0.06 CGC:0.40 CGG:0.10 CGT:0.38 CTA:0.04 CTC:0.10 CTG:0.50 CTT:0.10 GAA:0.69 GAC:0.37 GAG:0.31 GAT:0.63 GCA:0.21 GCC:0.27 GCG:0.36 GCT:0.16 GGA:0.11 GGC:0.41 GGG:0.15 GGT:0.34 GTA:0.15 GTC:0.22 GTG:0.37 GTT:0.26 TAA:0.64 TAC:0.43 TAG:0.07 TAT:0.57 TCA:0.12 TCC:0.15 TCG:0.15 TCT:0.15 TGA:0.29 TGC:0.56 TGG:1.00 TGT:0.44 TTA:0.13 TTC:0.43 TTG:0.13 TTT:0.57',
  g_gallus:
    'AAA:0.44 AAC:0.57 AAG:0.56 AAT:0.43 ACA:0.30 ACC:0.31 ACG:0.14 ACT:0.25 AGA:0.22 AGC:0.26 AGG:0.21 AGT:0.14 ATA:0.18 ATC:0.46 ATG:1.00 ATT:0.35 CAA:0.27 CAC:0.60 CAG:0.73 CAT:0.40 CCA:0.28 CCC:0.30 CCG:0.14 CCT:0.27 CGA:0.10 CGC:0.19 CGG:0.18 CGT:0.10 CTA:0.06 CTC:0.18 CTG:0.41 CTT:0.13 GAA:0.43 GAC:0.50 GAG:0.57 GAT:0.50 GCA:0.26 GCC:0.32 GCG:0.13 GCT:0.29 GGA:0.27 GGC:0.31 GGG:0.25 GGT:0.18 GTA:0.12 GTC:0.22 GTG:0.45 GTT:0.21 TAA:0.32 TAC:0.60 TAG:0.20 TAT:0.40 TCA:0.15 TCC:0.20 TCG:0.07 TCT:0.18 TGA:0.47 TGC:0.60 TGG:1.00 TGT:0.40 TTA:0.08 TTC:0.55 TTG:0.13 TTT:0.45',
  h_sapiens:
    'AAA:0.43 AAC:0.53 AAG:0.57 AAT:0.47 ACA:0.28 ACC:0.36 ACG:0.11 ACT:0.25 AGA:0.21 AGC:0.24 AGG:0.21 AGT:0.15 ATA:0.17 ATC:0.47 ATG:1.00 ATT:0.36 CAA:0.27 CAC:0.58 CAG:0.73 CAT:0.42 CCA:0.28 CCC:0.32 CCG:0.11 CCT:0.29 CGA:0.11 CGC:0.18 CGG:0.20 CGT:0.08 CTA:0.07 CTC:0.20 CTG:0.40 CTT:0.13 GAA:0.42 GAC:0.54 GAG:0.58 GAT:0.46 GCA:0.23 GCC:0.40 GCG:0.11 GCT:0.27 GGA:0.25 GGC:0.34 GGG:0.25 GGT:0.16 GTA:0.12 GTC:0.24 GTG:0.46 GTT:0.18 TAA:0.30 TAC:0.56 TAG:0.24 TAT:0.44 TCA:0.15 TCC:0.22 TCG:0.05 TCT:0.19 TGA:0.47 TGC:0.54 TGG:1.00 TGT:0.46 TTA:0.08 TTC:0.54 TTG:0.13 TTT:0.46',
  m_musculus:
    'AAA:0.39 AAC:0.57 AAG:0.61 AAT:0.43 ACA:0.29 ACC:0.35 ACG:0.10 ACT:0.25 AGA:0.22 AGC:0.24 AGG:0.22 AGT:0.15 ATA:0.16 ATC:0.50 ATG:1.00 ATT:0.34 CAA:0.26 CAC:0.59 CAG:0.74 CAT:0.41 CCA:0.29 CCC:0.30 CCG:0.10 CCT:0.31 CGA:0.12 CGC:0.17 CGG:0.19 CGT:0.08 CTA:0.08 CTC:0.20 CTG:0.39 CTT:0.13 GAA:0.41 GAC:0.55 GAG:0.59 GAT:0.45 GCA:0.23 GCC:0.38 GCG:0.09 GCT:0.29 GGA:0.26 GGC:0.33 GGG:0.23 GGT:0.18 GTA:0.12 GTC:0.25 GTG:0.46 GTT:0.17 TAA:0.28 TAC:0.57 TAG:0.23 TAT:0.43 TCA:0.14 TCC:0.22 TCG:0.05 TCT:0.20 TGA:0.49 TGC:0.52 TGG:1.00 TGT:0.48 TTA:0.07 TTC:0.56 TTG:0.13 TTT:0.44',
  m_musculus_domesticus:
    'AAA:0.58 AAC:0.59 AAG:0.42 AAT:0.41 ACA:0.40 ACC:0.28 ACG:0.08 ACT:0.24 AGA:0.34 AGC:0.23 AGG:0.25 AGT:0.13 ATA:0.29 ATC:0.43 ATG:1.00 ATT:0.27 CAA:0.24 CAC:0.65 CAG:0.76 CAT:0.35 CCA:0.34 CCC:0.30 CCG:0.10 CCT:0.26 CGA:0.10 CGC:0.13 CGG:0.13 CGT:0.06 CTA:0.14 CTC:0.21 CTG:0.35 CTT:0.13 GAA:0.49 GAC:0.61 GAG:0.51 GAT:0.39 GCA:0.30 GCC:0.36 GCG:0.11 GCT:0.23 GGA:0.29 GGC:0.32 GGG:0.22 GGT:0.17 GTA:0.19 GTC:0.24 GTG:0.43 GTT:0.14 TAA:0.27 TAC:0.59 TAG:0.45 TAT:0.41 TCA:0.21 TCC:0.21 TCG:0.06 TCT:0.16 TGA:0.27 TGC:0.55 TGG:1.00 TGT:0.45 TTA:0.07 TTC:0.61 TTG:0.10 TTT:0.39',
  s_cerevisiae:
    'AAA:0.58 AAC:0.41 AAG:0.42 AAT:0.59 ACA:0.30 ACC:0.22 ACG:0.14 ACT:0.35 AGA:0.48 AGC:0.11 AGG:0.21 AGT:0.16 ATA:0.27 ATC:0.26 ATG:1.00 ATT:0.46 CAA:0.69 CAC:0.36 CAG:0.31 CAT:0.64 CCA:0.42 CCC:0.15 CCG:0.12 CCT:0.31 CGA:0.07 CGC:0.06 CGG:0.04 CGT:0.14 CTA:0.14 CTC:0.06 CTG:0.11 CTT:0.13 GAA:0.70 GAC:0.35 GAG:0.30 GAT:0.65 GCA:0.29 GCC:0.22 GCG:0.11 GCT:0.38 GGA:0.22 GGC:0.19 GGG:0.12 GGT:0.47 GTA:0.21 GTC:0.21 GTG:0.19 GTT:0.39 TAA:0.47 TAC:0.44 TAG:0.23 TAT:0.56 TCA:0.21 TCC:0.16 TCG:0.10 TCT:0.26 TGA:0.30 TGC:0.37 TGG:1.00 TGT:0.63 TTA:0.28 TTC:0.41 TTG:0.29 TTT:0.59',
  a_thaliana:
    'TTT:21.8 TCT:25.2 TAT:14.6 TGT:10.5 TTC:20.7 TCC:11.2 TAC:13.7 TGC:7.2 TTA:12.7 TCA:18.3 TAA:0.9 TGA:1.2 TTG:20.9 TCG:9.3 TAG:0.5 TGG:12.5 CTT:24.1 CCT:18.7 CAT:13.8 CGT:9.0 CTC:16.1 CCC:5.3 CAC:8.7 CGC:3.8 CTA:9.9 CCA:16.1 CAA:19.4 CGA:6.3 CTG:9.8 CCG:8.6 CAG:15.2 CGG:4.9 ATT:21.5 ACT:17.5 AAT:22.3 AGT:14.0 ATC:18.5 ACC:10.3 AAC:20.9 AGC:11.3 ATA:12.6 ACA:15.7 AAA:30.8 AGA:19.0 ATG:24.5 ACG:7.7 AAG:32.7 AGG:11.0 GTT:27.2 GCT:28.3 GAT:36.6 GGT:22.2 GTC:12.8 GCC:10.3 GAC:17.2 GGC:9.2 GTA:9.9 GCA:17.5 GAA:34.3 GGA:24.2 GTG:17.4 GCG:9.0 GAG:32.2 GGG:10.2',
  d_rerio:
    'TTT:18.2 TCT:16.9 TAT:12.6 TGT:11.3 TTC:20.8 TCC:15.2 TAC:17.0 TGC:11.2 TTA:7.0 TCA:13.2 TAA:1.1 TGA:1.4 TTG:12.3 TCG:5.6 TAG:0.6 TGG:11.6 CTT:12.7 CCT:16.6 CAT:10.9 CGT:6.9 CTC:17.0 CCC:12.7 CAC:14.8 CGC:9.6 CTA:6.2 CCA:15.7 CAA:11.8 CGA:6.7 CTG:37.6 CCG:8.2 CAG:33.5 CGG:6.6 ATT:16.5 ACT:14.5 AAT:16.3 AGT:13.2 ATC:23.7 ACC:16.2 AAC:24.1 AGC:18.4 ATA:7.7 ACA:17.0 AAA:29.3 AGA:14.3 ATG:25.5 ACG:7.4 AAG:30.7 AGG:10.2 GTT:14.1 GCT:20.9 GAT:24.8 GGT:13.7 GTC:14.8 GCC:19.5 GAC:27.8 GGC:17.2 GTA:6.7 GCA:16.6 GAA:24.4 GGA:21.5 GTG:28.3 GCG:8.6 GAG:42.8 GGG:10.0',
};

export const SPECIES = [
  { id: 'e_coli', name: 'Escherichia coli', label: 'E. coli' },
  { id: 'h_sapiens', name: 'Homo sapiens', label: 'Human' },
  { id: 'm_musculus', name: 'Mus musculus', label: 'Mouse' },
  { id: 's_cerevisiae', name: 'Saccharomyces cerevisiae', label: 'Budding yeast' },
  { id: 'a_thaliana', name: 'Arabidopsis thaliana', label: 'Thale cress' },
  { id: 'd_melanogaster', name: 'Drosophila melanogaster', label: 'Fruit fly' },
  { id: 'd_rerio', name: 'Danio rerio', label: 'Zebrafish' },
  { id: 'c_elegans', name: 'Caenorhabditis elegans', label: 'Nematode' },
  { id: 'b_subtilis', name: 'Bacillus subtilis', label: 'Bacillus' },
  { id: 'g_gallus', name: 'Gallus gallus', label: 'Chicken' },
  { id: 'm_musculus_domesticus', name: 'Mus musculus domesticus', label: 'House mouse' },
];

const tableCache = new Map();

export function getCodonTable(speciesId) {
  if (tableCache.has(speciesId)) return tableCache.get(speciesId);
  const serialized = FREQUENCIES[speciesId];
  if (!serialized) return null;
  const raw = Object.fromEntries(serialized.split(' ').map((entry) => entry.split(':')));
  const totals = {};
  for (const codon of CODONS) {
    const aa = GENETIC_CODE[codon];
    totals[aa] = (totals[aa] || 0) + Number(raw[codon] || 0);
  }
  const rows = CODONS.map((codon) => {
    const aa = GENETIC_CODE[codon];
    return { codon, aa, frequency: Number(raw[codon] || 0) / totals[aa] };
  });
  const maxima = {};
  for (const row of rows) maxima[row.aa] = Math.max(maxima[row.aa] || 0, row.frequency);
  for (const row of rows) row.preferred = row.aa !== '*' && row.frequency === maxima[row.aa];
  const table = { rows, byCodon: Object.fromEntries(rows.map((row) => [row.codon, row])) };
  tableCache.set(speciesId, table);
  return table;
}

export function displayCodon(codon, alphabet) {
  return alphabet === 'rna' ? codon.replaceAll('T', 'U') : codon;
}
