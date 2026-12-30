"""Build the Windows distribution from the SDK archive, without publishing it."""
import os
import shutil
from zipfile import ZIP_DEFLATED, ZIP_STORED, ZipFile

from project import DEB_NAME, DOC_FILES, EXE_NAME, PACKAGE, RELEASE, ROOT, SDK_OUTPUT
from verify_package import verify


def main():
    os.chdir(ROOT)
    verify()
    RELEASE.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(SDK_OUTPUT / EXE_NAME, RELEASE / EXE_NAME)
    shutil.copyfile(PACKAGE, RELEASE / "TaiShanAI.eext")
    shutil.copyfile(SDK_OUTPUT / DEB_NAME, RELEASE / DEB_NAME)
    windows = RELEASE / "TaiShanAI-Windows.zip"
    with ZipFile(windows, "w", compression=ZIP_DEFLATED) as archive:
        archive.write(PACKAGE, "TaiShanAI.eext", compress_type=ZIP_STORED)
        for name in (EXE_NAME, DEB_NAME):
            archive.write(RELEASE / name, name)
        for name in (*DOC_FILES, "docs/licenses/easyeda-api-sdk-LICENSE"):
            archive.write(ROOT / name, name)
    with ZipFile(windows) as archive:
        if archive.testzip():
            raise RuntimeError("Release archive failed CRC verification")
    print(f"Local Windows release: {windows}")


if __name__ == "__main__":
    main()
