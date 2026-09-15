import os
import sys

search_term = "Fiche issue de Sage"
if len(sys.argv) > 1:
    search_term = sys.argv[1]

print(f"Searching for: {search_term}")
for root, dirs, files in os.walk("E:\\HubMarketing"):
    if ".git" in dirs:
        dirs.remove(".git")
    if "node_modules" in dirs:
        dirs.remove("node_modules")
    for file in files:
        if file.endswith((".js", ".jsx", ".ts", ".tsx", ".html", ".css", ".py", ".json", ".sql")):
            path = os.path.join(root, file)
            try:
                with open(path, "r", encoding="utf-8", errors="ignore") as f:
                    for i, line in enumerate(f, 1):
                        if search_term.lower() in line.lower():
                            print(f"{path}:{i}: {line.strip()}")
            except Exception as e:
                pass
