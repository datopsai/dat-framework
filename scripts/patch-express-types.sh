#!/bin/sh
# ============================================================================
# Patch Express 5 Type Definitions
#
# Express 5's @types/express-serve-static-core defines ParamsDictionary with
# `string | string[]` values (for wildcard routes). Since our codebase uses
# standard string params, we patch it back to `string` to avoid 100+ casts.
#
# This runs as a postinstall hook after npm install.
# Silently skips in Docker builds where the script path may not exist.
# ============================================================================

# Find all @types/express-serve-static-core index.d.ts files
found=0
for file in $(find . -path "*/node_modules/@types/express-serve-static-core/index.d.ts" 2>/dev/null); do
  if grep -q 'string | string\[\]' "$file" 2>/dev/null; then
    sed -i.bak 's/\[key: string\]: string | string\[\]/[key: string]: string/' "$file"
    rm -f "${file}.bak"
    found=$((found + 1))
  fi
done

if [ "$found" -gt 0 ]; then
  echo "Patched Express 5 types in $found file(s)"
fi

exit 0
