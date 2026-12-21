import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Experiment tracker: every research run is saved as one JSON file under
 * research/results/ with its full config and results, so runs can be
 * compared later (ablation: change ONE thing per experiment).
 */
export interface ExperimentRecord {
  experiment: string;
  createdAt: string;
  gitNote: string;
  config: unknown;
  dataSource: string;
  results: unknown;
}

export function resultsDir(): string {
  // Source lives in research/, compiled output in dist-research/research/;
  // anchor to the repo root (cwd when run via npm) so results always land
  // in research/results/ regardless of which copy executes.
  const here = dirname(fileURLToPath(import.meta.url));
  return here.includes('dist-research')
    ? join(process.cwd(), 'research', 'results')
    : join(here, 'results');
}

export async function saveExperiment(
  experiment: string,
  config: unknown,
  dataSource: string,
  results: unknown
): Promise<string> {
  const dir = resultsDir();
  await mkdir(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const safe = experiment.replace(/[^a-z0-9-_]+/gi, '-').toLowerCase();
  const path = join(dir, `${stamp}-${safe}.json`);
  const record: ExperimentRecord = {
    experiment,
    createdAt: new Date().toISOString(),
    gitNote: 'strategy/entry/risk rules unchanged; research-only run',
    config,
    dataSource,
    results
  };
  await writeFile(path, JSON.stringify(record, null, 2));
  return path;
}
