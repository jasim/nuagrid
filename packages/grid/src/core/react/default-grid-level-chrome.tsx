import type { GridLevelChrome } from "./GridLevel";
import { EmptyLevel } from "./EmptyLevel";
import { LevelStatusBand } from "./LevelStatusBand";

export const defaultGridLevelChrome: GridLevelChrome = {
  renderStatus: ({ path, retry }) => (
    <LevelStatusBand path={path} retry={retry} />
  ),
  renderEmpty: ({ path }) => <EmptyLevel path={path} />,
};
