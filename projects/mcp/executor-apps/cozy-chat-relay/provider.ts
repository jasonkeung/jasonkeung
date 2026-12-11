import { defineProvider, oauth2 } from "apps"
import { mcpHealth } from "apps/mcp"

export const url = "https://api.cozycommons.dev/mcp"

export const headers = (account: { fields: { access_token: string } }) => ({
  Authorization: "Bearer " + account.fields.access_token,
})

export const provider = defineProvider({
  name: "Cozy Commons",
  hosts: ["api.cozycommons.dev"],
  auth: {
    oauth: oauth2({
      discover: url,
    }),
  },
  health: (check) => mcpHealth(check, { url, headers: headers(check.account) }),
})
