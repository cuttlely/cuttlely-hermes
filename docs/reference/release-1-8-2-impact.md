# Hermes 1.8.2 documentation review

The release covers the PostgreSQL storage coordinator heartbeat and PostgreSQL table-picker and runtime identifier matching. The five-minute heartbeat helps prevent idle expiry; it does not establish a provider-specific cause or replace restart-required recovery after coordinator loss.

| Material                                         | Review outcome                                                                                                                                                                                       |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Changelog, release and upgrade guides            | Updated with both fixes, retained backup/operator guidance, and maintenance distribution boundaries.                                                                                                 |
| README and translations                          | Upcoming headlines added in English, Japanese, Korean, Simplified Chinese and Traditional Chinese. Current release pins are promoted by release preparation.                                         |
| Storage and Analyst guides, FAQ and how-to index | Updated with connection-health behavior, quoted-name matching, permission boundaries and troubleshooting.                                                                                            |
| CLI/widget READMEs and embed guide               | Reviewed and clarified: Hermes uses its separate container image and bundled widget or tagged source. This repository does not publish shared native npm packages.                                   |
| Docker/Compose and environment examples          | Existing Hermes image targets retained. Release preparation updates designated current pins; existing installation keys and durable storage settings remain required.                                |
| Public website                                   | Repository README, FAQ, changelog and guides feed the existing documentation build. No new feature asset is needed. The separately deployed native website is outside maintenance-image publication. |
| Screenshots, videos, brand artwork and diagrams  | Reviewed unchanged. Both fixes preserve the existing product controls and visual layout; no new screenshots or recordings are represented as deployment proof.                                       |
| Samples and provider/model references            | Reviewed unchanged. No sample contract, provider capability, price or model default changes in this release.                                                                                         |
| Project handoff                                  | Refresh separately against the observed final code and verification evidence. Publication and live deployment results remain separate claims.                                                        |

## Publication checks

Publish the immutable source tag, the tested `ghcr.io/cuttlely/cuttlely-hermes` versioned image, and the matching Linux amd64 archive with its SHA-256 checksum through the Hermes GitHub release. Verify anonymous image access and exact image/archive identity after publication. Do not publish `cuttlely` or `@cuttlely/chat` from this repository or move their native distribution tags.

Local and clean-runner verification, image startup, public artifact availability and existing-install upgrade verification are distinct results. Record only checks actually completed. No provider-specific incident-free duration or live upgrade is claimed by this document.
