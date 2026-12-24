// The Dock tile of the app while it isn't running (ADR 0179): the icon picked on this computer, which the bundle's
// own can't be (changing the bundle would break its signature). The Dock loads this plug-in (Info.plist
// `NSDockTilePlugIn`) in a process of its own, so it reads what the app keeps: the Dock's picture in the app's config
// folder (`app-icon-dock.png`, absent for the bundle's icon), read again when the app posts `<bundle id>.dockTile`.
// Built and signed by apps/desktop/scripts/dock-tile.sh.

#import <AppKit/AppKit.h>

@interface AgentesDockTile : NSObject <NSDockTilePlugIn>
@property(strong) NSDockTile *tile;
@property(copy) NSString *picture;
@property(strong) id observer;
@end

@implementation AgentesDockTile

- (void)setDockTile:(NSDockTile *)dockTile {
  [self stopObserving];
  self.tile = dockTile;
  if (!dockTile) return;
  // This bundle is <app>.app/Contents/PlugIns/DockTile.plugin.
  NSURL *app = [NSBundle bundleForClass:[self class]].bundleURL;
  for (int i = 0; i < 3; i++) app = app.URLByDeletingLastPathComponent;
  NSString *identifier = [NSBundle bundleWithURL:app].bundleIdentifier;
  NSURL *support = [NSFileManager.defaultManager URLsForDirectory:NSApplicationSupportDirectory
                                                        inDomains:NSUserDomainMask]
                       .firstObject;
  if (!identifier || !support) return;
  self.picture =
      [[support URLByAppendingPathComponent:identifier] URLByAppendingPathComponent:@"app-icon-dock.png"].path;
  __weak AgentesDockTile *weakSelf = self;
  self.observer = [NSDistributedNotificationCenter.defaultCenter
      addObserverForName:[identifier stringByAppendingString:@".dockTile"]
                  object:nil
                   queue:NSOperationQueue.mainQueue
              usingBlock:^(NSNotification *note) {
                [weakSelf show];
              }];
  [self show];
}

- (void)show {
  NSImage *image = self.picture ? [[NSImage alloc] initWithContentsOfFile:self.picture] : nil;
  if (image) {
    NSImageView *view = [NSImageView imageViewWithImage:image];
    view.imageScaling = NSImageScaleProportionallyUpOrDown;
    self.tile.contentView = view;
  } else {
    self.tile.contentView = nil;
  }
  [self.tile display];
}

- (void)stopObserving {
  if (self.observer) [NSDistributedNotificationCenter.defaultCenter removeObserver:self.observer];
  self.observer = nil;
}

- (void)dealloc {
  [self stopObserving];
}

@end
