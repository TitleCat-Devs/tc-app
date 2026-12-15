import type { WorkExtensionName } from "@t3tools/contracts";

const onePasswordStoreDigest = "50d4fd719222c22327352076f001602e921cf958749530954dec9d50513586d9";

export const packages = {
  "1Password": {
    id: "aeblfdkhhhdcdjpifhhbdiojplfjncoa",
    version: "8.12.50.20",
    sha256: onePasswordStoreDigest,
    store: {
      crx: "41b762541688473827161d97fc39f446e8806e46879a49bba49555375309ae89",
      unpacked: onePasswordStoreDigest,
      // Chrome adds this public CRX signing key to the installed manifest to retain the extension ID.
      manifestKey:
        "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAnHpaUll4uWujpAdbIXOQY2WE6hk8PllsYsnoUaj5qHXwv4IB6A9pONqGaTL2KL20u6E6XVhncY6Ae6SQSBQqiIkgjPsiG0NDNsDlju/kzBnfimKFC/bpzOrqFqbhswQHifnet5uHlpG97whTzLO3ka0M5aqB9V9mD/0qVXvNgAVVnSTULH254YqpeCcAhmsKiFZSL6OrOZmCp8kZ/OeOUK9iYWYylL7VcOXVrZf10EPrlaCNXzVk7K35dPuQ7svhA0Pgju3kngB4RLa5Iojhw3IT+B5+m8pisjOSd1oKMrRmhGs7rDhF5IEtAiVxqVp7uOOMPQj3vrbMDAzf7vqLtQIDAQAB",
    },
    popup: "popup/index.html",
    icon: "images/icons/onepassword-48.png",
    native: {
      host: "com.1password.1password",
      path: "/Applications/1Password.app/Contents/Library/LoginItems/1Password Browser Helper.app/Contents/MacOS/1Password-BrowserSupport",
      team: "2BUA8C4S2C",
      identifier: "com.1password.browser-support",
    },
  },
  TitleCat: {
    id: "bfckkngfioljnkbgfmoakedafldkfikl",
    version: "1.6.3",
    tree: "7a623b51b2f152e92d69843fc41385768d179d25",
    sha256: "f090bc453858bec5c38485ec61a337342cb83ec7539da865205c27e6df899622",
    bundled: "9c6ea8199f27e33bb9e75463667df76486dade2352ee2115f50122b16e58aa50",
    popup: "popup.html",
    icon: "icon-32.png",
  },
  Webshare: {
    id: "bdokeillmfmaogjpficejjcjekcflkdh",
    version: "1.0.26",
    sha256: "f341c0ecf06f498f36986def3f7816a9469fdbbcd7e61b5eabaf21005f733c49",
    store: {
      crx: "e3b6fabfdb96e17dabd27adc316656a175914d688bd4796a9c4bdb6fbd27a657",
      unpacked: "6354dd58d0d3a6b3958c9f8e20355628bb2f938ce9da931d7172b3cce5a6cd72",
    },
    popup: "popup.html",
    icon: "icon/default_32.png",
  },
  Granola: {
    id: "opaadbjlebbbnmjjgdmdllingedoleml",
    version: "0.4.19",
    sha256: "3f35a8e7bf690ee0f1568758e5ed917412b7ef55dc7b1c63ceea95b195239968",
    store: {
      crx: "68cbcec823ea24e10c5bb0b358989c05957b08dcc8e545c0261bcc8bf460caa1",
      unpacked: "c300807d6b0c0eb666ac1782e81f3451b26301441fc47a8d8994b11e40564968",
    },
    popup: "popup.html",
    icon: "icon/32.png",
    native: {
      host: "com.granola.app",
      path: "/Applications/Granola.app/Contents/Resources/native-host/chrome-extension-host",
      team: "QZ7DHHLN25",
      identifier: "chrome-extension-host",
    },
  },
} as const;
export const extensionNames = Object.keys(packages) as WorkExtensionName[];
export const extensionOrigin = (name: WorkExtensionName) =>
  "chrome-extension://" + packages[name].id + "/";
