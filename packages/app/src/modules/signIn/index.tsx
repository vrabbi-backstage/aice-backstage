import { createFrontendModule } from '@backstage/frontend-plugin-api';
import { SignInPageBlueprint } from '@backstage/plugin-app-react';
import { githubAuthApiRef } from '@backstage/core-plugin-api';

/**
 * GitHub sign-in. The signed-in user is resolved to a catalog User entity
 * whose name matches the GitHub username (see examples/org.yaml), so
 * ownership, "my services" and MCP calls are all tied to a real identity.
 * Guest stays available for offline rehearsals.
 */
export const signInModule = createFrontendModule({
  pluginId: 'app',
  extensions: [
    SignInPageBlueprint.make({
      params: {
        loader: async () => {
          const { SignInPage } = await import('@backstage/core-components');
          return props => (
            <SignInPage
              {...props}
              auto
              providers={[
                {
                  id: 'github-auth-provider',
                  title: 'GitHub',
                  message: 'Sign in using GitHub',
                  apiRef: githubAuthApiRef,
                },
                'guest',
              ]}
            />
          );
        },
      },
    }),
  ],
});
