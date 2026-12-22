import {
  OrganizationSwitcher as ClerkOrganizationSwitcher,
  useAuth,
} from "@clerk/tanstack-react-start";

// Both apps send organization changes through their picker route. With an
// active organization it reloads the app, discarding the previous query cache.
export function switchOptions(pickerUrl: string) {
  return {
    hidePersonal: true,
    skipInvitationScreen: true,
    afterSelectOrganizationUrl: pickerUrl,
    afterCreateOrganizationUrl: pickerUrl,
  };
}

export function OrganizationSwitcher({ pickerUrl }: { pickerUrl: string }) {
  const { orgId, orgRole } = useAuth();
  if (!orgId) return null;

  return (
    <ClerkOrganizationSwitcher
      {...switchOptions(pickerUrl)}
      organizationProfileMode="navigation"
      organizationProfileUrl="/members"
      appearance={{
        elements: {
          organizationSwitcherPopoverActionButton__manageOrganization:
            orgRole === "org:admin" ? {} : { display: "none" },
          organizationPreviewTextContainer__organizationSwitcherTrigger:
            "hidden! sm:block! max-w-28",
          organizationPreviewMainIdentifier__organizationSwitcherTrigger:
            "truncate",
        },
      }}
    />
  );
}
