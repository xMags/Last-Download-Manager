#pragma once

#include "browser/Protocol.h"
#include "core/Commands.h"
#include "core/TransferEngine.h"
#include "ui/Dialog.h"
#include "ui/MediaCatalog.h"
#include "ui/MediaPanelMenu.h"
#include "ui/StreamChoice.h"

#include <cstdint>
#include <functional>
#include <optional>
#include <string>
#include <utility>
#include <vector>

namespace ldm::ui {

// "Download video" for a page the user named (video-sites round 2, section 2.2): the right-click
// menu's item for a page or a link, or a page address in Add URL. Asks the site resolver about the
// page, then lists what it offers as the media panel would, and gives the chosen quality as the
// stream the panel would give. When the resolver finds nothing there, what the browser found
// playing in the page's tab is listed instead, as the panel lists it. Modal; the resolver's answer
// arrives through OnSiteLookedUp while it is open.
class SiteVideoDialog final : public Dialog {
public:
    struct Hooks {
        std::function<void(core::LookUpSiteVideoCommand)> lookUp;
        std::function<void(std::int64_t)> cancelLookup;
        // What the media panel offers for the page's tab, asked for when the resolver found
        // nothing; empty, or answering nothing, when the page is no tab's.
        std::function<std::optional<TabMedia>()> browserMedia;
    };

    SiteVideoDialog(const Theme& theme, browser::SiteRequest request, std::int64_t lookupId, Hooks hooks);

    // The chosen stream; nothing when the user cancelled, the page offered nothing, it lists
    // several videos (TakePlaylist) or a plain file the browser found was chosen (TakeFile).
    [[nodiscard]] std::optional<StreamCapture> Run(HWND owner);
    // The plain media file chosen among what the browser found, for the ordinary add flow.
    [[nodiscard]] std::optional<browser::Capture> TakeFile() { return std::move(file_); }
    // The videos of the page, when it lists several: the dialog closed for them to be picked.
    [[nodiscard]] std::optional<media::SitePlaylist> TakePlaylist() { return std::move(playlist_); }
    // An answer of the resolver; false when it is not for this dialog.
    bool OnSiteLookedUp(const core::SiteLookupFinished& finished);

private:
    bool OnInit() override;
    bool OnCommand(int id, int code, HWND control) override;
    void ShowOffer();
    // Lists what the browser found in the page's tab; false when it found nothing to offer.
    [[nodiscard]] bool ShowBrowserMedia();
    void FillList(const std::vector<std::pair<std::wstring, PanelAction>>& lines, const std::wstring& status);
    void Choose();

    browser::SiteRequest request_;
    std::int64_t lookupId_ = 0;
    Hooks hooks_;
    bool pending_ = false;
    TabMedia tab_;
    MediaItem item_;
    std::vector<PanelAction> actions_;  // per line of the list
    std::optional<StreamCapture> result_;
    std::optional<media::SitePlaylist> playlist_;
    // Set while the list shows what the browser found instead of the resolver's answer.
    std::optional<TabMedia> browserTab_;
    std::optional<browser::Capture> file_;
};

}  // namespace ldm::ui
