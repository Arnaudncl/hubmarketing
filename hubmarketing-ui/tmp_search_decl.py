import os

for root, dirs, files in os.walk("E:\\HubMarketing"):
    if ".git" in dirs:
        dirs.remove(".git")
    if "node_modules" in dirs:
        dirs.remove("node_modules")
    if "releases" in dirs:
        dirs.remove("releases")
    for file in files:
        if file.endswith((".js", ".jsx", ".ts", ".tsx", ".html")):
            path = os.path.join(root, file)
            try:
                with open(path, "r", encoding="utf-8", errors="ignore") as f:
                    for i, line in enumerate(f, 1):
                        if "PRODUCTS" in line and ("=" in line or "let " in line or "const " in line or "window" in line):
                            # let's only print if it contains variable definition patterns
                            if "const PRODUCTS =" in line or "let PRODUCTS =" in line or "var PRODUCTS =" in line or "window.PRODUCTS" in line:
                                print(f"{path}:{i}: {line.strip()}")
            except Exception as e:
                pass
