import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { FtypeLabel } from '../dialogs/FeatureInfoDialog';
import { TooltipProvider } from '../components/ui/tooltip';
import { I18nProvider } from '../i18n';

describe('feature type translation hint', () => {
  it('offers a tooltip that directs users to CDS', () => {
    const html = renderToString(
      <I18nProvider>
        <TooltipProvider>
          <FtypeLabel />
        </TooltipProvider>
      </I18nProvider>,
    );

    expect(html).toContain('data-slot="tooltip-trigger"');
    expect(html).toContain('To show a feature translation, change its type to CDS.');
    expect(html).toContain('Type');
  });
});
