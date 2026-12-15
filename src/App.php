<?php
// phpcs:disable WordPress.NamingConventions.PrefixAllGlobals.NonPrefixedHooknameFound -- base_app_initialized is provided by the shared base app.
namespace Memex;

use WpApp\WpApp;
use WpApp\BaseApp;
use Memex\Importer\Importer;
use Memex\Importer\Job;

class App extends BaseApp {
	private $app_registered = false;
	private $runtime_registered = false;

	public function __construct() {
		$this->app = new WpApp(
			$this->get_template_dir(),
			$this->get_url_path(),
			array(
				'require_login'                => true,
				'app_name'                     => 'Memex',
				'pwa'                          => OfflineCapture::pwa_config(),
				'launcher'                     => true,
				'app_icon'                     => plugins_url( 'assets/icon.svg', dirname( __DIR__ ) . '/memex.php' ),
				'show_masterbar_for_anonymous' => false,
				'show_dark_mode_toggle'        => false,
				// Owned content: REST reads are gated with the app's capability and
				// OpenStation keeps these menus out of its dock.
				'post_types'                   => array( CPT::POST_TYPE, Reminder::POST_TYPE ),
				'taxonomies'                   => array( CPT::TAXONOMY ),
			)
		);
		add_filter( 'my_apps_upcoming_memex', array( $this, 'upcoming_reminders' ) );
		add_filter( 'my_apps_widgets', array( $this, 'register_launcher_widgets' ) );
	}

	public function upcoming_reminders( array $events ): array {
		if ( ! current_user_can( 'read' ) ) {
			return $events;
		}
		foreach ( Reminder::for_current_user()['upcoming'] as $reminder ) {
			$due = get_post_meta( $reminder->ID, Reminder::META_DUE_AT, true );
			if ( ! $due || post_password_required( $reminder ) ) {
				continue;
			}
			$events[] = array(
				'when'  => strtotime( $due . ' UTC' ),
				'title' => $reminder->post_title,
				'url'   => home_url( '/memex/reminders' ),
			);
		}
		return $events;
	}

	public function register_launcher_widgets( array $widgets ): array {
		if ( current_user_can( 'read' ) ) {
			$widgets['memex-recent'] = array(
				'app'      => 'memex',
				'name'     => __( 'Recent notes', 'memex' ),
				'layout'   => 'list',
				'icon_background' => 'linear-gradient(135deg, #4f46e5, #9333ea)',
				'callback' => array( $this, 'recent_notes_widget' ),
			);
			if ( current_user_can( 'edit_posts' ) ) {
				$widgets['memex-recent']['actions']['new-note'] = array(
					'label' => __( 'New note', 'memex' ),
					'icon'  => 'dashicons-plus-alt2',
					'url'   => home_url( '/memex/new' ),
				);
			}
		}
		return $widgets;
	}

	public function recent_notes_widget(): array {
		$notes = get_posts(
			array(
				'post_type'      => CPT::POST_TYPE,
				'post_status'    => CPT::readable_statuses(),
				'posts_per_page' => 3,
				'orderby'        => 'modified',
				'order'          => 'DESC',
				'has_password'   => false,
				'author'         => get_current_user_id(),
			)
		);
		$items = array();
		foreach ( $notes as $note ) {
			if ( current_user_can( 'read_post', $note->ID ) ) {
				$items[] = array(
					'title' => get_the_title( $note ),
					'url'   => CPT::url( $note ),
				);
			}
		}
		return array(
			'items' => $items,
			'empty' => __( 'No notes yet.', 'memex' ),
		);
	}

	protected function get_url_path(): string {
		return 'memex';
	}

	protected function get_template_dir(): string {
		return dirname( __DIR__ ) . '/templates';
	}

	protected function setup_database(): void {
		// Memex stores notes as a CPT + tag taxonomy + post_meta. No custom tables.
		// App::init() is itself invoked on `init:5`, so registering the CPT
		// directly here runs within init — which is what WP expects. Adding it
		// via `add_action('init', ...)` from inside an init callback queues a
		// callback that never fires (PHP's foreach-over-priority-5 has already
		// been snapshotted).
		CPT::register();
	}

	protected function setup_routes(): void {
		foreach ( array( '', 'notes', 'note/{slug}', 'edit/{slug}', 'new', 'search', 'settings', 'daily', 'daily/{date}', 'graph', 'backlinks/{slug}', 'tags', 'tag/{slug}', 'orphans', 'broken', 'quick-capture', 'capture' ) as $path ) {
			$this->app->route( $path, 'index.php' );
		}
		// Existing server-driven import, export, and reminder workflows remain available.
		foreach ( array( 'import', 'export', 'reminders' ) as $path ) { $this->app->route( $path ); }
	}

	protected function setup_menu(): void {
		$this->app->add_menu_item( '', __( 'Home', 'memex' ), home_url( '/memex/' ) );
		$this->app->add_menu_item( 'notes', __( 'All Notes', 'memex' ), home_url( '/memex/notes' ) );
		$this->app->add_menu_item( 'daily', __( 'Today', 'memex' ), home_url( '/memex/daily' ) );
		$this->app->add_menu_item( 'reminders', __( 'Reminders', 'memex' ), home_url( '/memex/reminders' ) );
		$this->app->add_menu_item( 'search', __( 'Search', 'memex' ), home_url( '/memex/search' ) );
		$this->app->add_menu_item( 'graph', __( 'Graph', 'memex' ), home_url( '/memex/graph' ), [ 'separator_before' => true ] );
		$this->app->add_menu_item( 'tags', __( 'Tags', 'memex' ), home_url( '/memex/tags' ) );
		$this->app->add_menu_item( 'orphans', __( 'Orphans', 'memex' ), home_url( '/memex/orphans' ) );
		$this->app->add_menu_item( 'broken', __( 'Broken Links', 'memex' ), home_url( '/memex/broken' ) );
		$this->app->add_menu_item( 'import', __( 'Import', 'memex' ), home_url( '/memex/import' ), [ 'separator_before' => true ] );
		$this->app->add_menu_item( 'export', __( 'Export', 'memex' ), home_url( '/memex/export' ) );
		$this->app->add_menu_item( 'settings', __( 'Settings', 'memex' ), home_url( '/memex/settings' ), [ 'separator_before' => true ] );
	}

	public function register_app() {
		if ( $this->app_registered ) {
			return;
		}

		$this->setup_routes();
		$this->app->init();

		$this->app_registered = true;
	}

	public function init() {
		if ( $this->runtime_registered ) {
			return;
		}

		$this->runtime_registered = true;

		$this->register_app();
		$this->setup_database();
		$this->setup_menu();

		do_action( 'base_app_initialized', $this );

		OfflineCapture::register();
		Shell::register();
		DailyNote::register();
		Links::register();
		Reminder::register();
		AI::register();

		// Keep direct wp-admin edits compatible with note links.
		add_filter(
			'wp_rest_search_handlers',
			static function ( $handlers ) {
				foreach ( $handlers as $i => $h ) {
					if ( $h instanceof \WP_REST_Post_Search_Handler && ! $h instanceof NoteSearch ) {
						$handlers[ $i ] = new NoteSearch();
						break;
					}
				}
				return $handlers;
			}
		);

		// Route memex_note permalinks through the WpApp (/memex/note/{slug}).
		add_filter( 'post_type_link', array( CPT::class, 'filter_permalink' ), 10, 2 );

		// Enqueue app assets when a memex template is about to render.
		add_action( 'wp_app_before_render', array( $this, 'enqueue_assets' ) );
		// If a user opens wp-admin directly, keep the block editor note-aware.
		add_action( 'enqueue_block_editor_assets', array( $this, 'enqueue_block_editor_assets' ) );
		add_action( 'admin_post_memex_quick_capture', array( $this, 'handle_quick_capture' ) );
		add_action( 'admin_post_memex_create_note', array( $this, 'handle_create_note' ) );
		add_action( 'admin_post_memex_update_note', array( $this, 'handle_update_note' ) );
		add_action( 'admin_post_memex_export', array( $this, 'handle_export' ) );
		add_action( 'admin_post_memex_export_note', array( $this, 'handle_export_note' ) );
		add_action( 'wp_ajax_memex_title_suggest', array( $this, 'ajax_title_suggest' ) );
		add_action( 'wp_ajax_memex_toggle_task', array( $this, 'ajax_toggle_task' ) );
		add_action( 'wp_ajax_memex_import_start', array( $this, 'ajax_import_start' ) );
		add_action( 'wp_ajax_memex_import_step', array( $this, 'ajax_import_step' ) );
		add_action( 'wp_ajax_memex_import_cancel', array( $this, 'ajax_import_cancel' ) );
		add_action( Job::CRON_HOOK, array( Job::class, 'cleanup_stale' ) );
	}

	public function enqueue_block_editor_assets() {
		$screen = function_exists( 'get_current_screen' ) ? get_current_screen() : null;
		if ( ! $screen || CPT::POST_TYPE !== $screen->post_type ) {
			return;
		}
		$base = plugin_dir_url( dirname( __DIR__ ) . '/memex.php' );
		wp_enqueue_script(
			'memex-block-editor',
			$base . 'assets/memex-editor.js',
			array(
				'wp-data',
				'wp-dom-ready',
				'wp-api-fetch',
				'wp-url',
				'wp-i18n',
				'wp-blocks',
				'wp-element',
				'wp-block-editor',
				'wp-components',
			),
			MEMEX_VERSION,
			true
		);
	}

	public function enqueue_assets( $template_path = '' ) {
		if ( ! did_action( 'wp_enqueue_scripts' ) ) { do_action( 'wp_enqueue_scripts' ); }
		$base     = plugin_dir_url( dirname( __DIR__ ) . '/memex.php' );
		$css_ver  = OfflineCapture::asset_version();
		$js_ver   = hash_file( 'sha256', dirname( __DIR__ ) . '/assets/memex.js' );
		if ( in_array( basename( $template_path ), array( 'index.php', 'wp-app-shell.php' ), true ) ) {
			$scope = $this->get_url_path();
			wp_app_enqueue_style( 'memex', $base . 'assets/memex.css?ver=' . $css_ver, array(), false, $scope );
			wp_app_enqueue_script( 'memex-overtype', $base . 'assets/vendor/overtype/overtype.min.js?ver=' . $css_ver, array(), false, true, $scope );
			wp_app_enqueue_script( 'memex-marked', $base . 'assets/vendor/marked/marked.umd.js?ver=' . $css_ver, array(), false, true, $scope );
			wp_app_enqueue_script( 'memex-sidebar', $base . 'assets/memex-sidebar.js?ver=' . $css_ver, array(), false, true, $scope );
			wp_app_enqueue_script( 'memex-shell', $base . 'assets/memex-shell.js?ver=' . $css_ver, array( 'memex-overtype', 'memex-marked', 'memex-sidebar' ), false, true, $scope );
			if ( function_exists( 'wp_app_enqueue_block_styles' ) ) { wp_app_enqueue_block_styles(); }
			return;
		}

		// The admin-ajax URL has to come from the server: guessing it from
		// window.location.origin drops any subdirectory the site lives in, and
		// an environment that redirects such a request to the real one (as the
		// WordPress Playground service worker does for its /scope:.../ prefix)
		// turns our POSTs into bodyless GETs.
		$inline = 'window.memexAjaxUrl = ' . wp_json_encode( admin_url( 'admin-ajax.php' ) ) . ';';
		$scope = $this->get_url_path();
		wp_app_enqueue_style( 'memex', $base . 'assets/memex.css?ver=' . $css_ver, array(), false, $scope );
		wp_app_add_inline_script( 'memex-config', $inline, false, $scope );
		wp_app_enqueue_script( 'memex-sidebar', $base . 'assets/memex-sidebar.js?ver=' . $css_ver, array(), false, true, $scope );
		wp_app_enqueue_script( 'memex', $base . 'assets/memex.js?ver=' . $js_ver, array( 'memex-sidebar' ), false, true, $scope );
	}

	public function activate(): void {
		CPT::register();
		Reminder::activate();
		flush_rewrite_rules();
	}

	public function deactivate(): void {
		Reminder::deactivate();
		Job::unschedule_cleanup();
		flush_rewrite_rules();
	}

	/* ─── Form handlers ─── */

	public function handle_quick_capture() {
		check_admin_referer( 'memex_quick_capture' );
		if ( ! is_user_logged_in() ) {
			wp_die( esc_html__( 'Please log in.', 'memex' ) );
		}
		// phpcs:ignore WordPress.Security.ValidatedSanitizedInput.InputNotSanitized -- note body; wp_update_post() runs it through kses for users without unfiltered_html.
		$raw = isset( $_POST['content'] ) ? trim( wp_unslash( $_POST['content'] ) ) : '';
		if ( '' === $raw ) {
			wp_safe_redirect( home_url( '/memex/' ) );
			exit;
		}

		$note = DailyNote::get_or_create( DailyNote::today() );
		if ( ! $note ) {
			wp_die( esc_html__( 'Could not create daily note.', 'memex' ) );
		}

		$timestamp = wp_date( 'H:i' );
		$new_block = self::plain_text_to_paragraph_blocks( $raw, $timestamp );
		$existing  = trim( $note->post_content );
		$appended  = ( '' === $existing ? '' : $existing . "\n\n" ) . $new_block;
		wp_update_post(
			array(
				'ID'           => $note->ID,
				'post_content' => $appended,
			)
		);
		wp_safe_redirect( CPT::url( $note->ID ) );
		exit;
	}

	public function handle_create_note() {
		check_admin_referer( 'memex_create_note' );
		if ( ! is_user_logged_in() ) {
			wp_die( esc_html__( 'Please log in.', 'memex' ) );
		}
		$title = isset( $_POST['title'] ) ? sanitize_text_field( wp_unslash( $_POST['title'] ) ) : '';
		if ( ! empty( $_POST['daily'] ) ) {
			if ( ! current_user_can( 'edit_posts' ) ) {
				wp_die( esc_html__( 'Not allowed.', 'memex' ) );
			}
			$date = sanitize_text_field( wp_unslash( $_POST['daily'] ) );
			// phpcs:ignore WordPress.Security.ValidatedSanitizedInput.InputNotSanitized -- markdown is converted and sanitized by wp_insert_post().
			$text = isset( $_POST['content'] ) ? trim( wp_unslash( $_POST['content'] ) ) : '';
			$result = DailyNote::save_new( $date, $title, self::markdown_to_html( $text ), ! empty( $_POST['publish'] ) );
			if ( is_wp_error( $result ) ) {
				wp_die( esc_html( $result->get_error_message() ) );
			}
			wp_safe_redirect( home_url( '/memex/edit/' . rawurlencode( $result->post_name ?: (string) $result->ID ) ) );
			exit;
		}
		if ( '' === $title ) {
			wp_safe_redirect( home_url( '/memex/' ) );
			exit;
		}
		$parent = isset( $_POST['parent'] ) ? self::valid_parent( (int) $_POST['parent'] ) : 0;
		if ( $parent ) {
			$matches = get_posts(
				array(
					'post_type'      => CPT::POST_TYPE,
					'post_status'    => CPT::readable_statuses(),
					'post_parent'    => $parent,
					'title'          => $title,
					'posts_per_page' => 1,
				)
			);
			$existing = $matches ? $matches[0]->ID : 0;
		} else {
			$existing = Links::resolve( $title );
		}
		if ( $existing ) {
			wp_safe_redirect( CPT::url( $existing ) );
			exit;
		}
		$id = wp_insert_post(
			array(
				'post_type'   => CPT::POST_TYPE,
				'post_title'  => $title,
				'post_status' => 'publish',
				'post_parent' => $parent,
			),
			true
		);
		if ( is_wp_error( $id ) || ! $id ) {
			wp_die( esc_html__( 'Could not create note.', 'memex' ) );
		}
		wp_safe_redirect( home_url( '/memex/edit/' . rawurlencode( get_post_field( 'post_name', $id ) ?: (string) $id ) ) );
		exit;
	}

	/**
	 * Sanitize a requested parent: must be a readable note and must not be the
	 * note itself or one of its descendants (which would create a cycle).
	 *
	 * @return int Parent ID, or 0 for top level.
	 */
	private static function valid_parent( int $parent, int $self = 0 ): int {
		if ( ! $parent || ! CPT::is_note( $parent ) ) {
			return 0;
		}
		if ( $self && in_array( $self, CPT::ancestor_ids( $parent ), true ) ) {
			return 0;
		}
		return $parent;
	}

	public function handle_update_note() {
		$id = isset( $_POST['id'] ) ? (int) $_POST['id'] : 0;
		check_admin_referer( 'memex_update_note_' . $id );

		$post = get_post( $id );
		if ( ! $post || CPT::POST_TYPE !== $post->post_type ) {
			wp_die( esc_html__( 'Note not found.', 'memex' ) );
		}
		if ( ! current_user_can( 'edit_post', $id ) ) {
			wp_die( esc_html__( 'Not allowed.', 'memex' ) );
		}

		$title = isset( $_POST['title'] ) ? sanitize_text_field( wp_unslash( $_POST['title'] ) ) : '';
		// phpcs:ignore WordPress.Security.ValidatedSanitizedInput.InputNotSanitized -- note body; wp_update_post() runs it through kses for users without unfiltered_html.
		$text  = isset( $_POST['content'] ) ? trim( wp_unslash( $_POST['content'] ) ) : '';
		if ( '' === $title ) {
			wp_safe_redirect( add_query_arg( 'error', 'missing-title', home_url( '/memex/edit/' . rawurlencode( $post->post_name ?: (string) $id ) ) ) );
			exit;
		}

		$content = self::markdown_to_html( $text );
		$update  = array(
			'ID'           => $id,
			'post_title'   => $title,
			'post_content' => $content,
			'post_status'  => 'draft' === $post->post_status && get_post_meta( $id, CPT::META_DAILY, true ) && empty( $_POST['publish'] ) ? 'draft' : 'publish',
		);
		if ( isset( $_POST['parent'] ) ) {
			$update['post_parent'] = self::valid_parent( (int) $_POST['parent'], $id );
		}
		// The in-app editor does not manage reminder blocks; keep existing
		// reminder records intact instead of reconciling against plain text.
		remove_action( 'save_post_' . CPT::POST_TYPE, array( Reminder::class, 'on_save_note' ), 25 );
		$result = wp_update_post( wp_slash( $update ), true );
		add_action( 'save_post_' . CPT::POST_TYPE, array( Reminder::class, 'on_save_note' ), 25, 2 );
		if ( is_wp_error( $result ) ) {
			wp_die( esc_html__( 'Could not save note.', 'memex' ) );
		}
		delete_post_meta( $id, CPT::META_STUB );
		wp_safe_redirect( CPT::url( $id ) );
		exit;
	}

	/* ─── Chunked import (driven by assets/memex.js) ─── */

	/**
	 * Receive the upload, detect the importer and create a job. The browser
	 * then calls `memex_import_step` until the job reports `done`.
	 */
	public function ajax_import_start() {
		check_ajax_referer( 'memex_import' );
		if ( ! current_user_can( 'edit_posts' ) ) {
			wp_send_json_error( array( 'message' => __( 'Not allowed.', 'memex' ) ), 403 );
		}
		if ( empty( $_FILES['import_file']['tmp_name'] ) || ! empty( $_FILES['import_file']['error'] ) ) {
			wp_send_json_error( array( 'message' => __( 'Please select a file to import.', 'memex' ) ), 400 );
		}

		$file_tmp  = sanitize_text_field( wp_unslash( $_FILES['import_file']['tmp_name'] ) );
		$file_name = isset( $_FILES['import_file']['name'] ) ? sanitize_file_name( $_FILES['import_file']['name'] ) : '';

		$type     = isset( $_POST['type'] ) ? sanitize_key( $_POST['type'] ) : 'auto';
		$importer = 'auto' === $type
			? Importer::detect( $file_tmp, $file_name )
			: Importer::from_type( $type );
		if ( ! $importer ) {
			wp_send_json_error( array( 'message' => __( 'Could not detect the file type. Please pick one explicitly.', 'memex' ) ), 400 );
		}

		$job = Job::create( get_current_user_id(), $importer, $file_tmp, $file_name );
		if ( is_wp_error( $job ) ) {
			wp_send_json_error(
				array(
					'code'    => $job->get_error_code(),
					'message' => $job->get_error_message(),
					'status'  => $job->get_error_data(),
				),
				409
			);
		}
		wp_send_json_success( $job->status() );
	}

	public function ajax_import_step() {
		$job = $this->import_job_from_request();
		// The browser can ask for shorter steps when its connection keeps timing out.
		// phpcs:ignore WordPress.Security.NonceVerification.Missing -- import_job_from_request() checked the nonce above.
		$seconds = isset( $_POST['budget'] ) ? (float) $_POST['budget'] : Job::TIME_BUDGET;
		$seconds = max( 1.0, min( 10.0, $seconds ) );
		/**
		 * Filter how many seconds of work one import step may do.
		 *
		 * @param float $seconds Requested budget, already clamped to 1–10.
		 */
		$seconds = (float) apply_filters( 'memex_import_step_seconds', $seconds );
		wp_send_json_success( $job->step( $seconds ) );
	}

	public function ajax_import_cancel() {
		$job = $this->import_job_from_request();
		$job->cancel();
		wp_send_json_success( array( 'job' => $job->id() ) );
	}

	private function import_job_from_request(): Job {
		check_ajax_referer( 'memex_import' );
		if ( ! current_user_can( 'edit_posts' ) ) {
			wp_send_json_error( array( 'message' => __( 'Not allowed.', 'memex' ) ), 403 );
		}
		$job = Job::load( isset( $_POST['job'] ) ? sanitize_text_field( wp_unslash( $_POST['job'] ) ) : '' );
		if ( ! $job || $job->owner() !== get_current_user_id() ) {
			wp_send_json_error( array( 'message' => __( 'Import not found. It may have finished or been cancelled.', 'memex' ) ), 404 );
		}
		return $job;
	}

	public function handle_export() {
		check_admin_referer( 'memex_export' );
		if ( ! current_user_can( 'edit_posts' ) ) {
			wp_die( esc_html__( 'Not allowed.', 'memex' ) );
		}

		$zip_path = wp_tempnam( 'memex-export.zip' );
		$count    = Exporter::build_zip( $zip_path );
		if ( is_wp_error( $count ) ) {
			wp_delete_file( $zip_path );
			wp_safe_redirect( add_query_arg( 'error', $count->get_error_code(), home_url( '/memex/export' ) ) );
			exit;
		}

		$filename = sanitize_file_name( get_bloginfo( 'name' ) ?: 'memex' ) . '-notes-' . wp_date( 'Y-m-d' ) . '.zip';
		nocache_headers();
		header( 'Content-Type: application/zip' );
		header( 'Content-Disposition: attachment; filename="' . $filename . '"' );
		header( 'Content-Length: ' . filesize( $zip_path ) );
		readfile( $zip_path ); // phpcs:ignore WordPress.WP.AlternativeFunctions.file_system_operations_readfile
		wp_delete_file( $zip_path );
		exit;
	}

	public function handle_export_note() {
		$id = isset( $_GET['id'] ) ? (int) $_GET['id'] : 0;
		check_admin_referer( 'memex_export_note_' . $id );

		$post = get_post( $id );
		if ( ! $post || CPT::POST_TYPE !== $post->post_type || ! current_user_can( 'read_post', $id ) ) {
			wp_die( esc_html__( 'Note not found.', 'memex' ) );
		}

		$markdown = Exporter::note_to_markdown( $post );
		$filename = Exporter::filename( $post->post_title, (int) $post->ID ) . '.md';
		nocache_headers();
		header( 'Content-Type: text/markdown; charset=UTF-8' );
		header( 'Content-Disposition: attachment; filename="' . str_replace( '"', '', $filename ) . '"' );
		echo $markdown; // phpcs:ignore WordPress.Security.EscapeOutput.OutputNotEscaped
		exit;
	}

	/**
	 * Turn a plain-text textarea value into a valid WordPress paragraph-block sequence.
	 *
	 * WordPress parses `<!-- wp:paragraph --><p>…</p><!-- /wp:paragraph -->` natively;
	 * bare `<p>` can be treated as a single classic block. This helper emits one
	 * `wp:paragraph` per blank-line-separated paragraph, preserves single-line breaks
	 * as `<br>`, and HTML-escapes user input. Quick capture can pass a timestamp
	 * to prefix the first block.
	 */
	private static function plain_text_to_paragraph_blocks( string $text, string $timestamp = '' ): string {
		return Content::plain_text_to_blocks( $text, $timestamp );
	}

	private static function markdown_to_html( string $markdown ): string {
		return Content::markdown_to_html( $markdown );
	}

	public static function content_to_editor_text( string $content ): string {
		return Content::editor_text_from_html( $content );
	}

	public function ajax_title_suggest() {
		if ( ! is_user_logged_in() ) {
			wp_send_json_error( array( 'message' => 'auth' ), 401 );
		}
		// phpcs:ignore WordPress.Security.NonceVerification.Recommended -- read-only title lookup for the [[ autocomplete.
		$q       = isset( $_GET['q'] ) ? sanitize_text_field( wp_unslash( $_GET['q'] ) ) : '';
		$results = Search::title_suggest( $q, 10 );
		wp_send_json_success( $results );
	}

	/**
	 * Toggle a task list checkbox from the note view.
	 *
	 * The checkbox is addressed by its position among all checkboxes in the
	 * stored content, which matches DOM order in the rendered note.
	 */
	public function ajax_toggle_task() {
		$id = isset( $_POST['id'] ) ? (int) $_POST['id'] : 0;
		check_ajax_referer( 'memex_toggle_task_' . $id );

		$post = get_post( $id );
		if ( ! $post || CPT::POST_TYPE !== $post->post_type ) {
			wp_send_json_error( array( 'message' => 'not-found' ), 404 );
		}
		if ( ! current_user_can( 'edit_post', $id ) ) {
			wp_send_json_error( array( 'message' => 'forbidden' ), 403 );
		}
		$index   = isset( $_POST['index'] ) ? (int) $_POST['index'] : -1;
		$checked = ! empty( $_POST['checked'] ) && '0' !== $_POST['checked'] && 'false' !== $_POST['checked'];
		$content = Content::set_task_checked( (string) $post->post_content, $index, $checked );
		if ( null === $content ) {
			wp_send_json_error( array( 'message' => 'no-such-task' ), 409 );
		}
		if ( $content === $post->post_content ) {
			wp_send_json_success( array( 'checked' => $checked ) );
		}

		remove_action( 'save_post_' . CPT::POST_TYPE, array( Reminder::class, 'on_save_note' ), 25 );
		$result = wp_update_post(
			wp_slash(
				array(
					'ID'           => $id,
					'post_content' => $content,
				)
			),
			true
		);
		add_action( 'save_post_' . CPT::POST_TYPE, array( Reminder::class, 'on_save_note' ), 25, 2 );
		if ( is_wp_error( $result ) ) {
			wp_send_json_error( array( 'message' => $result->get_error_message() ), 500 );
		}
		wp_send_json_success( array( 'checked' => $checked ) );
	}

}
