/**
 * SitesTab — Settings › Sites: the two per-person site lists.
 *
 * They used to sit at the bottom of Settings › Connectors. Slice 2a made
 * Connectors an admin page (only admins define connectors), and these lists
 * belong to everyone, so they got a page of their own. The panels are reused
 * as they were; this tab is the page (its `h1` is "Sites") and stacks them, each
 * a section opening at `h2`.
 *
 * The two are deliberately separate stores (see each panel): Allowed sites is
 * which hosts an agent's sandbox may open network connections to (per agent);
 * Sites we read without asking is which hosts `web_extract` may fetch a page
 * from without stopping to ask (per person). Folding them together would mean
 * approving one page read also opened raw sockets to that host.
 */
import { ListPage, Stack } from '@project-ax/ui';
import { useAdminPage } from '@/components/admin/admin-page';
import { AllowedSitesPanel } from './AllowedSitesPanel';
import { RememberedSitesPanel } from './RememberedSitesPanel';

export function SitesTab() {
  return (
    <ListPage {...useAdminPage('sites')}>
      <Stack gap="section">
        <AllowedSitesPanel />
        <RememberedSitesPanel />
      </Stack>
    </ListPage>
  );
}
