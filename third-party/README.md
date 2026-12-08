# Runtime notices

Packaged Lascoria includes Node.js (with its distribution LICENSE copied as NODE-LICENSE) and the official Muse SDK (MIT). MUSE-SDK-LICENSE matches the LICENSE in the published SDK package pinned by package-lock.json. The SDK plugin build CLI is unused. Its esbuild dependency is installed for development by npm and omitted from shipped runtime resources.

Muse Code itself is installed separately from Meta's official, version-pinned artifact manifest after an explicit user action. Lascoria does not claim ownership of Muse or an independent redistribution licence for its binary. Review vendor terms before product release. The bundle's provenance.json records Node/SDK versions, target, build mode and binary SHA-256 checksums.
